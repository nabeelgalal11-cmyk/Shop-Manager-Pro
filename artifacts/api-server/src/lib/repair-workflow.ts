/**
 * Transactional repair-order workflow.  Routes deliberately stay thin and
 * call this module; no route is allowed to write the repair-domain tables
 * directly.  Database numeric values are converted at this boundary rather
 * than being calculated with JavaScript floating point values.
 */
import { randomBytes, createHash } from "node:crypto";
import {
  db, customersTable, employeesTable, estimateApprovalItemsTable,
  estimateApprovalsTable, estimateItemsTable, estimateRevisionsTable, discountCodePoliciesTable,
  idempotencyKeysTable, inventoryTable, invoiceItemsTable, invoicesTable, paymentsTable, repairOrderEventsTable, repairOrdersTable,
  repairOrderWorkItemsTable, stockMovementsTable, vehiclesTable,
  declinedWorkEventsTable, declinedWorkRecommendationsTable,
  calculateInvoiceTotals, canTransitionEstimateRevision, canTransitionRepairOrder,
  lineTotalCents,
} from "@workspace/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { escapeHtml, sendTemplatedEmail } from "./email.js";
import { getShopDocumentInfo } from "./shop-settings.js";
import { WorkflowError } from "./workflow-error.js";
export { WorkflowError } from "./workflow-error.js";
import { snapshotEstimatePricing } from "./estimate-pricing.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const cents = (value: unknown): bigint => {
  const text = String(value ?? "").trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) throw new WorkflowError("Invalid money value");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2)) * (whole.startsWith("-") ? -1n : 1n);
};
const milli = (value: unknown): bigint => {
  const text = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) throw new WorkflowError("Invalid quantity");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 1000n + BigInt((fraction + "000").slice(0, 3));
};
const money = (value: bigint) => {
  const sign = value < 0n ? "-" : "";
  const n = value < 0n ? -value : value;
  return `${sign}${n / 100n}.${(n % 100n).toString().padStart(2, "0")}`;
};
const quantity = (value: bigint) => `${value / 1000n}.${(value % 1000n).toString().padStart(3, "0")}`;
const normalizeDiscountCode = (value: unknown) => typeof value === "string" ? value.trim().toUpperCase() : "";
const dateOnly = (value: unknown, field: string): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new WorkflowError(`Invalid ${field}`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new WorkflowError(`Invalid ${field}`);
  return value;
};
async function lockDiscountCodes(tx: Tx, codes: string[]) {
  for (const code of [...new Set(codes)].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${code}, 0))`);
  }
}
async function assertDiscountCodesAvailable(tx: Tx, codes: string[]) {
  const normalizedCodes = [...new Set(codes.map(normalizeDiscountCode).filter(Boolean))].sort();
  await lockDiscountCodes(tx, normalizedCodes);
  for (const code of normalizedCodes) {
    const [policy] = await tx.select({
      expiresOn: discountCodePoliciesTable.expiresOn,
      redemptionLimit: discountCodePoliciesTable.redemptionLimit,
      today: sql<string>`CURRENT_DATE::text`,
    }).from(discountCodePoliciesTable)
      .where(eq(discountCodePoliciesTable.code, code));
    if (!policy) continue;
    if (policy.expiresOn && policy.expiresOn < policy.today) {
      throw new WorkflowError(`Discount code ${code} has expired`, 409);
    }
    if (policy.redemptionLimit != null) {
      const [redemptions] = await tx.select({
        count: sql<number>`count(distinct ${invoicesTable.id})::int`,
      }).from(invoiceItemsTable)
        .innerJoin(invoicesTable, eq(invoicesTable.id, invoiceItemsTable.invoiceId))
        .where(and(
          eq(invoiceItemsTable.kind, "discount"),
          sql`upper(trim(${invoiceItemsTable.discountCode})) = ${code}`,
          sql`${invoicesTable.status} <> 'void'`,
        ));
      if (Number(redemptions.count) >= policy.redemptionLimit) {
        throw new WorkflowError(`Discount code ${code} has reached its redemption limit`, 409);
      }
    }
  }
}
const timestamp = (value: unknown, field: string): Date | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new WorkflowError(`Invalid ${field}`);
    return value;
  }
  if (typeof value !== "string") throw new WorkflowError(`Invalid ${field}`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new WorkflowError(`Invalid ${field}`);
  return parsed;
};
const event = (tx: Tx, repairOrderId: number, eventType: any, actorId: number | null, payload: Record<string, unknown> = {}) =>
  tx.insert(repairOrderEventsTable).values({ repairOrderId, eventType, actorId, payload });
const snapshot = (customer: any, vehicle: any) => ({
  customer: {
    id: customer.id,
    firstName: customer.firstName,
    lastName: customer.lastName,
    email: customer.email,
    phone: customer.phone,
    taxExempt: customer.taxExempt === true,
    taxExemptNumber: customer.taxExemptNumber ?? null,
  },
  vehicle: { id: vehicle.id, year: vehicle.year, make: vehicle.make, model: vehicle.model, vin: vehicle.vin, licensePlate: vehicle.licensePlate },
});

export async function createRepairOrder(input: {
  customerId: number; vehicleId: number; assignedToId?: number | null; priority?: "low" | "normal" | "high" | "urgent";
  complaint?: string | null; diagnosis?: string | null; notes?: string | null; mileageIn?: number | null; promisedAt?: Date | string | null;
  openedAt?: Date | string | null;
}, actorId: number) {
  return db.transaction(async (tx) => {
    const [[actor], [customer], [vehicle]] = await Promise.all([
      tx.select({ id: employeesTable.id }).from(employeesTable).where(eq(employeesTable.id, actorId)).for("update"),
      tx.select().from(customersTable).where(eq(customersTable.id, input.customerId)).for("update"),
      tx.select().from(vehiclesTable).where(eq(vehiclesTable.id, input.vehicleId)).for("update"),
    ]);
    if (!actor) throw new WorkflowError("Authenticated employee no longer exists", 401);
    if (!customer) throw new WorkflowError("Customer not found", 404);
    if (!vehicle || vehicle.customerId !== customer.id) throw new WorkflowError("Vehicle does not belong to customer", 422);
    const promisedAt = timestamp(input.promisedAt, "promisedAt");
    const openedAt = timestamp(input.openedAt, "openedAt");
    if (openedAt === null) throw new WorkflowError("Work order date is required");
    const [ro] = await tx.insert(repairOrdersTable).values({
      customerId: input.customerId,
      vehicleId: input.vehicleId,
      assignedToId: input.assignedToId ?? null,
      priority: input.priority ?? "normal",
      complaint: input.complaint ?? null,
      diagnosis: input.diagnosis ?? null,
      notes: input.notes ?? null,
      mileageIn: input.mileageIn ?? null,
      promisedAt,
      openedAt,
      createdById: actorId,
      status: "open",
      orderNumber: `RO-${Date.now()}-${randomBytes(3).toString("hex")}`,
    }).returning();
    await event(tx, ro.id, "opened", actorId);
    return ro;
  });
}

export async function updateIntake(repairOrderId: number, version: number, input: Partial<{
  assignedToId: number | null; priority: "low" | "normal" | "high" | "urgent"; complaint: string | null;
  diagnosis: string | null; notes: string | null; mileageIn: number | null; mileageOut: number | null; promisedAt: Date | string | null;
  openedAt: Date | string | null;
}>, actorId: number) {
  const allowed = ["assignedToId", "priority", "complaint", "diagnosis", "notes", "mileageIn", "mileageOut", "promisedAt", "openedAt"] as const;
  const patch = Object.fromEntries(Object.entries(input).filter(([key]) => (allowed as readonly string[]).includes(key)));
  if (Object.prototype.hasOwnProperty.call(patch, "promisedAt")) {
    patch.promisedAt = timestamp(patch.promisedAt, "promisedAt") ?? null;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "openedAt")) {
    const openedAt = timestamp(patch.openedAt, "openedAt");
    if (!openedAt) throw new WorkflowError("Work order date is required");
    patch.openedAt = openedAt;
  }
  return db.transaction(async (tx) => {
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Repair order not found", 404);
    if (ro.version !== version) throw new WorkflowError("Repair order was changed by another user", 409);
    const isClosed = ro.status === "completed" || ro.status === "cancelled";
    const isWorkOrderDateOnlyUpdate = Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, "openedAt");
    if (isClosed && !isWorkOrderDateOnlyUpdate) throw new WorkflowError("Only the work-order date can be edited on a closed repair order", 409);
    const [updated] = await tx.update(repairOrdersTable).set({ ...patch, version: ro.version + 1, updatedAt: new Date() })
      .where(eq(repairOrdersTable.id, repairOrderId)).returning();
    await event(tx, repairOrderId, "note_added", actorId, { fields: Object.keys(patch) });
    return updated;
  });
}

export type DraftItem = { position: number; kind: "part" | "labor" | "fee" | "discount"; description: string; discountCode?: string | null; discountExpiresOn?: string | null; discountRedemptionLimit?: number | null; quantity: string | number; unitPrice: string | number; priceIncludesTax?: boolean; unitCost?: string | number | null; inventoryItemId?: number | null; estimatedHours?: string | number | null; warrantyMonths?: number | null; warrantyMiles?: number | null };
export async function createRevision(repairOrderId: number, kind: "estimate" | "supplement", actorId: number, taxRateBps = 0) {
  return db.transaction(async (tx) => {
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Repair order not found", 404);
    if (ro.status === "completed" || ro.status === "cancelled") throw new WorkflowError("Closed repair orders cannot be revised", 409);
    if (kind === "supplement") {
      const approved = await tx.select({ id: estimateRevisionsTable.id }).from(estimateRevisionsTable)
        .where(and(eq(estimateRevisionsTable.repairOrderId, repairOrderId), sql`${estimateRevisionsTable.status} IN ('approved', 'partially_approved')`)).limit(1);
      if (!approved.length) throw new WorkflowError("A supplement requires an initial authorization", 409);
    }
    const [[customer], [vehicle], [max]] = await Promise.all([
      tx.select().from(customersTable).where(eq(customersTable.id, ro.customerId)),
      tx.select().from(vehiclesTable).where(eq(vehiclesTable.id, ro.vehicleId)),
      tx.select({ max: sql<number>`coalesce(max(${estimateRevisionsTable.revisionNo}), 0)::int` }).from(estimateRevisionsTable).where(eq(estimateRevisionsTable.repairOrderId, repairOrderId)),
    ]);
    if (!customer || !vehicle) throw new WorkflowError("Repair order references missing customer or vehicle", 409);
    const [revision] = await tx.insert(estimateRevisionsTable).values({
      repairOrderId,
      revisionNo: max.max + 1,
      kind,
      taxRateBps: customer.taxExempt ? 0 : taxRateBps,
      customerSnapshot: snapshot(customer, vehicle).customer,
      vehicleSnapshot: snapshot(customer, vehicle).vehicle,
      createdById: actorId,
    }).returning();
    await event(tx, repairOrderId, kind === "supplement" ? "supplement_created" : "estimate_created", actorId, { revisionId: revision.id });
    return revision;
  });
}

export async function replaceDraftItems(revisionId: number, items: DraftItem[], actorId: number) {
  return db.transaction(async (tx) => {
    const [revision] = await tx.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.id, revisionId)).for("update");
    if (!revision) throw new WorkflowError("Revision not found", 404);
    if (revision.status !== "draft") throw new WorkflowError("Only draft revisions are editable", 409);
    if (new Set(items.map((item) => item.position)).size !== items.length || items.some((item) => item.position < 1 || !item.description.trim())) throw new WorkflowError("Items require unique positive positions and descriptions");
    if (items.some((item) => item.priceIncludesTax && item.kind !== "part")) throw new WorkflowError("Only part prices can include tax");
    if (items.some((item) => (item.discountCode?.trim().length ?? 0) > 64)) throw new WorkflowError("Discount codes must be 64 characters or fewer");
    const policyItems = items.filter((item) =>
      item.discountExpiresOn !== undefined || item.discountRedemptionLimit !== undefined,
    );
    if (policyItems.some((item) => item.kind !== "discount" || !normalizeDiscountCode(item.discountCode))) {
      throw new WorkflowError("Expiry dates and redemption limits require a discount code");
    }
    if (policyItems.length) {
      const [actor] = await tx.select({ roles: employeesTable.roles }).from(employeesTable)
        .where(eq(employeesTable.id, actorId));
      if (!actor?.roles?.some((role) => role === "admin" || role === "manager")) {
        throw new WorkflowError("Only managers can change discount code rules", 403);
      }
      const policies = new Map<string, { expiresOn?: string | null; redemptionLimit?: number | null }>();
      for (const item of policyItems) {
        const code = normalizeDiscountCode(item.discountCode);
        const expiresOn = item.discountExpiresOn === undefined
          ? undefined
          : dateOnly(item.discountExpiresOn, "discount code expiry date");
        const redemptionLimit = item.discountRedemptionLimit === undefined
          ? undefined
          : item.discountRedemptionLimit ?? null;
        if (redemptionLimit != null && (!Number.isSafeInteger(redemptionLimit) || redemptionLimit < 1)) {
          throw new WorkflowError("Redemption limits must be positive whole numbers");
        }
        const prior = policies.get(code);
        if (prior &&
          ((prior.expiresOn !== undefined && expiresOn !== undefined && prior.expiresOn !== expiresOn) ||
          (prior.redemptionLimit !== undefined && redemptionLimit !== undefined && prior.redemptionLimit !== redemptionLimit))) {
          throw new WorkflowError(`Discount code ${code} has conflicting rules in this estimate`);
        }
        policies.set(code, {
          expiresOn: expiresOn === undefined ? prior?.expiresOn : expiresOn,
          redemptionLimit: redemptionLimit === undefined ? prior?.redemptionLimit : redemptionLimit,
        });
      }
      await lockDiscountCodes(tx, [...policies.keys()]);
      for (const [code, policy] of policies) {
        const [existingPolicy] = await tx.select().from(discountCodePoliciesTable)
          .where(eq(discountCodePoliciesTable.code, code));
        await tx.insert(discountCodePoliciesTable).values({
          code,
          expiresOn: policy.expiresOn === undefined ? existingPolicy?.expiresOn ?? null : policy.expiresOn,
          redemptionLimit: policy.redemptionLimit === undefined ? existingPolicy?.redemptionLimit ?? null : policy.redemptionLimit,
          updatedAt: new Date(),
        }).onConflictDoUpdate({
          target: discountCodePoliciesTable.code,
          set: {
            expiresOn: policy.expiresOn === undefined ? existingPolicy?.expiresOn ?? null : policy.expiresOn,
            redemptionLimit: policy.redemptionLimit === undefined ? existingPolicy?.redemptionLimit ?? null : policy.redemptionLimit,
            updatedAt: new Date(),
          },
        });
      }
    }
    await assertDiscountCodesAvailable(tx, items
      .filter((item) => item.kind === "discount")
      .map((item) => item.discountCode ?? ""));
    const [repairOrder] = await tx.select({ customerId: repairOrdersTable.customerId })
      .from(repairOrdersTable)
      .where(eq(repairOrdersTable.id, revision.repairOrderId));
    const [customer] = repairOrder
      ? await tx.select({ taxExempt: customersTable.taxExempt }).from(customersTable).where(eq(customersTable.id, repairOrder.customerId))
      : [];
    const taxExempt = customer?.taxExempt === true || revision.customerSnapshot?.taxExempt === true;
    const taxRateBps = taxExempt ? 0 : revision.taxRateBps;
    const totals = calculateInvoiceTotals(
      items.map((item) => ({ quantityMilli: milli(item.quantity), unitPriceCents: cents(item.unitPrice), kind: item.kind, taxable: !item.priceIncludesTax })),
      BigInt(taxRateBps),
      taxExempt,
    );
    await tx.delete(estimateItemsTable).where(eq(estimateItemsTable.estimateRevisionId, revisionId));
    if (items.length) await tx.insert(estimateItemsTable).values(items.map((item) => ({ ...item, discountCode: item.kind === "discount" ? item.discountCode?.trim().toUpperCase() || null : null, priceIncludesTax: item.kind === "part" && item.priceIncludesTax === true, estimateRevisionId: revisionId, quantity: quantity(milli(item.quantity)), unitPrice: money(cents(item.unitPrice)), unitCost: item.unitCost == null ? null : money(cents(item.unitCost)), estimatedHours: item.estimatedHours == null ? null : String(item.estimatedHours) })));
    const [updated] = await tx.update(estimateRevisionsTable).set({
      taxRateBps,
      subtotal: money(totals.subtotalCents),
      taxAmount: money(totals.taxCents),
      total: money(totals.totalCents),
      pricingSnapshot: null,
      updatedAt: new Date(),
    }).where(eq(estimateRevisionsTable.id, revisionId)).returning();
    await event(tx, revision.repairOrderId, "note_added", actorId, { revisionId, itemCount: items.length });
    return updated;
  });
}

type EstimateEmailResult = {
  ok: boolean;
  error?: string;
  provider?: string;
};

async function sendEstimateEmail(revision: {
  repairOrderId: number;
  revisionNo: number;
  total: string;
  publicToken: string | null;
  customerSnapshot: Record<string, unknown>;
}): Promise<EstimateEmailResult> {
  const customer = revision.customerSnapshot;
  const customerEmail = typeof customer.email === "string" ? customer.email.trim() : "";
  if (!customerEmail) return { ok: false, error: "Customer has no email address on file" };
  if (!revision.publicToken) return { ok: false, error: "Estimate approval link was not created" };

  const configuredBase = process.env.PUBLIC_BASE_URL?.trim();
  if (!configuredBase) return { ok: false, error: "PUBLIC_BASE_URL is not configured" };

  let estimateUrl: string;
  try {
    const base = new URL(configuredBase);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) {
      return { ok: false, error: "PUBLIC_BASE_URL must be an absolute HTTP(S) URL" };
    }
    estimateUrl = new URL(`/estimate/${encodeURIComponent(revision.publicToken)}`, base).toString();
  } catch {
    return { ok: false, error: "PUBLIC_BASE_URL must be an absolute HTTP(S) URL" };
  }

  try {
    const shop = await getShopDocumentInfo();
    const result = await sendTemplatedEmail("estimate_sent", customerEmail, {
      customerName: escapeHtml(`${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || "Customer"),
      shopName: escapeHtml(shop.shopName),
      estimateNumber: `RO-${revision.repairOrderId}-REV-${revision.revisionNo}`,
      total: escapeHtml(`$${revision.total}`),
      estimateUrl: escapeHtml(estimateUrl),
    });
    return { ok: result.ok, error: result.error, provider: result.provider };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Estimate email failed" };
  }
}

export async function sendRevision(revisionId: number, actorId: number, overrideReason?: string) {
  const revision = await db.transaction(async (tx) => {
    const [revision] = await tx.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.id, revisionId)).for("update");
    if (!revision) throw new WorkflowError("Revision not found", 404);
    const [[ro], items, sent] = await Promise.all([
      tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, revision.repairOrderId)).for("update"),
      tx.select({ id: estimateItemsTable.id }).from(estimateItemsTable).where(eq(estimateItemsTable.estimateRevisionId, revisionId)),
      tx.select({ id: estimateRevisionsTable.id }).from(estimateRevisionsTable).where(and(eq(estimateRevisionsTable.repairOrderId, revision.repairOrderId), eq(estimateRevisionsTable.status, "sent"))).for("update"),
    ]);
    if (revision.status !== "draft" || !canTransitionEstimateRevision(revision.status, "sent")) throw new WorkflowError("Revision cannot be sent", 409);
    if (!items.length) throw new WorkflowError("A revision needs at least one item");
    if (sent.length) throw new WorkflowError("Only one revision may await a decision", 409);
    if (!ro || !canTransitionRepairOrder(ro.status, "awaiting_approval")) throw new WorkflowError("Repair order cannot await approval", 409);
    const pricing = await snapshotEstimatePricing(revisionId);
    const reason = typeof overrideReason === "string" ? overrideReason.trim() : "";
    let marginOverride: { reason: string; at: Date } | null = null;
    if (pricing.belowMinimum) {
      const [actor] = await tx.select({ roles: employeesTable.roles }).from(employeesTable).where(eq(employeesTable.id, actorId));
      if (!actor?.roles.some((role) => role === "admin" || role === "manager")) {
        throw new WorkflowError(
          `Projected margin ${pricing.projectedMarginPct}% is below the ${pricing.minimumMarginPct}% minimum. A manager must send it with an override reason.`,
          403,
        );
      }
      if (reason.length < 5 || reason.length > 500) {
        throw new WorkflowError("A manager override reason of 5 to 500 characters is required");
      }
      marginOverride = { reason, at: new Date() };
    } else if (reason) {
      throw new WorkflowError("An override reason is only accepted when the estimate is below its minimum margin");
    }
    const pricingLines = Array.isArray((pricing as any).lines) ? (pricing as any).lines : [];
    for (const line of pricingLines) {
      if (line.unitCost != null) {
        await tx.update(estimateItemsTable).set({ unitCost: String(line.unitCost) })
          .where(and(eq(estimateItemsTable.id, Number(line.id)), eq(estimateItemsTable.estimateRevisionId, revisionId)));
      }
    }
    const token = randomBytes(32).toString("base64url");
    const [updated] = await tx.update(estimateRevisionsTable).set({
      status: "sent",
      publicToken: token,
      sentAt: new Date(),
      pricingSnapshot: pricing,
      marginOverrideReason: marginOverride?.reason ?? null,
      marginOverrideById: marginOverride ? actorId : null,
      marginOverrideAt: marginOverride?.at ?? null,
      updatedAt: new Date(),
    }).where(eq(estimateRevisionsTable.id, revisionId)).returning();
    await tx.update(repairOrdersTable).set({ status: "awaiting_approval", version: ro.version + 1, updatedAt: new Date() }).where(eq(repairOrdersTable.id, ro.id));
    await event(tx, ro.id, revision.kind === "supplement" ? "supplement_sent" : "estimate_sent", actorId, {
      revisionId,
      priorOperationalStatus: revision.kind === "supplement" ? ro.status : null,
      ...(marginOverride ? {
        marginOverrideReason: marginOverride.reason,
        projectedMarginPct: pricing.projectedMarginPct,
        minimumMarginPct: pricing.minimumMarginPct,
      } : {}),
    });
    return updated;
  });
  const email = await sendEstimateEmail(revision);
  return {
    ...revision,
    emailSent: email.ok,
    emailError: email.ok ? null : email.error || "Estimate email failed",
    emailProvider: email.provider ?? null,
  };
}

export async function resendRevision(revisionId: number) {
  const [revision] = await db.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.id, revisionId));
  if (!revision) throw new WorkflowError("Revision not found", 404);
  if (revision.status !== "sent") {
    throw new WorkflowError("Only estimates awaiting customer decision can be resent", 409);
  }

  const email = await sendEstimateEmail(revision);
  return {
    ...revision,
    emailSent: email.ok,
    emailError: email.ok ? null : email.error || "Estimate email failed",
    emailProvider: email.provider ?? null,
  };
}

export async function sendInvoiceEmail(invoiceId: number) {
  const [invoice] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, invoiceId));
  if (!invoice) throw new WorkflowError("Invoice not found", 404);
  if (!["issued", "partially_paid", "paid"].includes(invoice.status)) {
    throw new WorkflowError("Only issued invoices can be emailed", 409);
  }

  const customer = invoice.customerSnapshot;
  const customerEmail = typeof customer.email === "string" ? customer.email.trim() : "";
  if (!customerEmail) return { ...invoice, emailSent: false, emailError: "Customer has no email address on file", emailProvider: null };
  if (!invoice.publicToken) return { ...invoice, emailSent: false, emailError: "Invoice payment link was not created", emailProvider: null };

  const configuredBase = process.env.PUBLIC_BASE_URL?.trim();
  if (!configuredBase) return { ...invoice, emailSent: false, emailError: "PUBLIC_BASE_URL is not configured", emailProvider: null };

  let paymentUrl: string;
  try {
    const base = new URL(configuredBase);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) {
      return { ...invoice, emailSent: false, emailError: "PUBLIC_BASE_URL must be an absolute HTTP(S) URL", emailProvider: null };
    }
    paymentUrl = new URL(`/pay/${encodeURIComponent(invoice.publicToken)}`, base).toString();
  } catch {
    return { ...invoice, emailSent: false, emailError: "PUBLIC_BASE_URL must be an absolute HTTP(S) URL", emailProvider: null };
  }

  const vehicle = invoice.vehicleSnapshot;
  const vehicleInfo = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "your vehicle";
  const payLinkSection = cents(invoice.balance) > 0n
    ? `<p style="text-align:center;margin:28px 0;"><a href="${escapeHtml(paymentUrl)}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold;">Pay invoice online</a></p><p style="font-size:12px;color:#6b7280;word-break:break-all;">Or open this link: ${escapeHtml(paymentUrl)}</p>`
    : `<p style="color:#166534;font-weight:bold;">This invoice is paid. No payment is due.</p>`;

  try {
    const shop = await getShopDocumentInfo();
    const result = await sendTemplatedEmail("invoice_sent", customerEmail, {
      customerName: escapeHtml(`${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || "Customer"),
      shopName: escapeHtml(shop.shopName),
      invoiceNumber: escapeHtml(invoice.invoiceNumber),
      total: escapeHtml(`$${invoice.total}`),
      balance: escapeHtml(`$${invoice.balance}`),
      dueDate: "Due upon receipt",
      vehicleInfo: escapeHtml(vehicleInfo),
      payLinkSection,
    });
    return { ...invoice, emailSent: result.ok, emailError: result.ok ? null : result.error || "Invoice email failed", emailProvider: result.provider ?? null };
  } catch (error) {
    return { ...invoice, emailSent: false, emailError: error instanceof Error ? error.message : "Invoice email failed", emailProvider: null };
  }
}

export async function decideRevision(token: string, input: { signerName: string; signerEmail?: string | null; decision: "approved" | "declined"; approvedItemIds: number[]; declinedItemIds: number[]; requestIp?: string; requestUserAgent?: string }) {
  return db.transaction(async (tx) => {
    const [revision] = await tx.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.publicToken, token)).for("update");
    if (!revision) throw new WorkflowError("Decision link not found", 404);
    if (revision.status !== "sent") throw new WorkflowError("This decision link has already been used", 409);
    if (!input.signerName.trim()) throw new WorkflowError("Signer name is required");
    const [[ro], items] = await Promise.all([tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, revision.repairOrderId)).for("update"), tx.select().from(estimateItemsTable).where(eq(estimateItemsTable.estimateRevisionId, revision.id)).orderBy(asc(estimateItemsTable.position))]);
    const approved = new Set(input.approvedItemIds), declined = new Set(input.declinedItemIds), ids = new Set(items.map((item) => item.id));
    if (approved.size + declined.size !== ids.size || [...approved, ...declined].some((id) => !ids.has(id)) || [...approved].some((id) => declined.has(id))) throw new WorkflowError("Every revision item must be decided exactly once");
    if (input.decision === "approved" && !approved.size) throw new WorkflowError("Approved decision requires approved items");
    if (input.decision === "declined" && approved.size) throw new WorkflowError("Declined decision cannot approve items");
    const decision = !approved.size ? "declined" : declined.size ? "partially_approved" : "approved";
    const hash = createHash("sha256").update(JSON.stringify({ revisionId: revision.id, decision, signer: input.signerName, approved: [...approved].sort() })).digest("hex");
    const [approval] = await tx.insert(estimateApprovalsTable).values({ estimateRevisionId: revision.id, decision, signerName: input.signerName.trim(), signerEmail: input.signerEmail ?? null, documentHash: hash, requestIp: input.requestIp ?? null, requestUserAgent: input.requestUserAgent ?? null, decidedAt: new Date() }).returning();
    const decidedItems = await tx.insert(estimateApprovalItemsTable).values(items.map((item) => ({ approvalId: approval.id, estimateItemId: item.id, decision: (approved.has(item.id) ? "approved" : "declined") as "approved" | "declined" }))).returning();
    const declinedRows = items.filter((item) => declined.has(item.id) && item.kind !== "discount");
    if (declinedRows.length) {
      const approvalItemByEstimateItem = new Map(decidedItems.map((row) => [row.estimateItemId, row]));
      const declinedAt = new Date();
      const recommendations = await tx.insert(declinedWorkRecommendationsTable).values(declinedRows.map((item) => ({
        sourceApprovalItemId: approvalItemByEstimateItem.get(item.id)!.id,
        sourceEstimateItemId: item.id,
        sourceRevisionId: revision.id,
        sourceRepairOrderId: ro!.id,
        customerId: ro!.customerId,
        vehicleId: ro!.vehicleId,
        descriptionSnapshot: item.description,
        kind: item.kind,
        originalQuantity: item.kind === "labor" ? item.estimatedHours ?? item.quantity : item.quantity,
        originalUnitPrice: item.unitPrice,
        originalQuotedAmount: money(lineTotalCents({ quantityMilli: milli(item.kind === "labor" ? item.estimatedHours ?? item.quantity : item.quantity), unitPriceCents: cents(item.unitPrice), kind: item.kind })),
        priceIncludesTaxSnapshot: item.kind === "part" && item.priceIncludesTax === true,
        originalMileage: ro!.mileageOut ?? ro!.mileageIn ?? null,
        declinedAt,
        priority: ro!.priority,
      }))).onConflictDoNothing().returning();
      if (recommendations.length) {
        await tx.insert(declinedWorkEventsTable).values(recommendations.map((row) => ({
          recommendationId: row.id,
          actorId: null,
          eventType: "created",
          payload: { sourceRevisionId: revision.id, sourceApprovalItemId: row.sourceApprovalItemId },
        })));
      }
    }
    if (approved.size) {
      // Positions are aggregate-global, not revision-local.  This prevents a
      // supplement's position 1 from colliding with the original estimate.
      const [{ maxPosition }] = await tx.select({ maxPosition: sql<number>`coalesce(max(${repairOrderWorkItemsTable.position}), 0)::int` })
        .from(repairOrderWorkItemsTable).where(eq(repairOrderWorkItemsTable.repairOrderId, revision.repairOrderId));
      const approvedItems = items.filter((item) => approved.has(item.id));
      const existing = await tx.select().from(repairOrderWorkItemsTable)
        .where(inArray(repairOrderWorkItemsTable.sourceEstimateItemId, approvedItems.map((item) => item.id)));
      const existingBySource = new Map(existing.map((item) => [item.sourceEstimateItemId, item]));
      const missing = approvedItems.filter((item) => !existingBySource.has(item.id));
      if (missing.length) {
        await tx.insert(repairOrderWorkItemsTable).values(missing.map((item, index) => ({
          repairOrderId: revision.repairOrderId, sourceEstimateItemId: item.id,
          position: maxPosition + index + 1, kind: item.kind, description: item.description, discountCode: item.discountCode,
           quantity: item.quantity, unitPrice: item.unitPrice, priceIncludesTax: item.priceIncludesTax, unitCost: item.unitCost, estimatedHours: item.estimatedHours,
        })));
      }
      if (existing.some((item) => item.repairOrderId !== revision.repairOrderId)) throw new WorkflowError("Authorized source item belongs to another repair order", 409);
    }
    await tx.update(estimateRevisionsTable).set({ status: decision, updatedAt: new Date() }).where(eq(estimateRevisionsTable.id, revision.id));
    if (!ro) throw new WorkflowError("Repair order missing", 409);
    // A supplement pauses an already-authorized workflow only while awaiting a
    // decision.  Its decision must restore that operational state rather than
    // sending an in-progress RO back to diagnosis.
    const hasPerformedWork = revision.kind === "supplement" && (await tx.select({ id: repairOrderWorkItemsTable.id }).from(repairOrderWorkItemsTable).where(and(eq(repairOrderWorkItemsTable.repairOrderId, revision.repairOrderId), eq(repairOrderWorkItemsTable.status, "performed"))).limit(1)).length > 0;
    const nextStatus = revision.kind === "supplement" ? (hasPerformedWork ? "in_progress" : "authorized") : approved.size ? "authorized" : "diagnosing";
    if (!canTransitionRepairOrder(ro.status, nextStatus)) throw new WorkflowError("Repair order cannot transition after decision", 409);
    await tx.update(repairOrdersTable).set({ status: nextStatus, version: ro.version + 1, updatedAt: new Date() }).where(eq(repairOrdersTable.id, ro.id));
    await event(tx, ro.id, revision.kind === "supplement" ? "supplement_decided" : "estimate_decided", null, { revisionId: revision.id, approvalId: approval.id, decision });
    return { revisionId: revision.id, approvalId: approval.id, decision };
  });
}

export type DeclinedWorkStatus = "open" | "deferred" | "completed_elsewhere" | "superseded" | "closed" | "carried_forward";
export type DeclinedWorkPriority = "low" | "normal" | "high" | "urgent";

export async function listDeclinedWork(filters: {
  customerId?: number; vehicleId?: number; status?: DeclinedWorkStatus | "active"; priority?: DeclinedWorkPriority;
  assignedToId?: number; limit?: number; offset?: number; createdById?: number;
}) {
  const where = [
    filters.customerId ? eq(declinedWorkRecommendationsTable.customerId, filters.customerId) : undefined,
    filters.vehicleId ? eq(declinedWorkRecommendationsTable.vehicleId, filters.vehicleId) : undefined,
    filters.status === "active"
      ? inArray(declinedWorkRecommendationsTable.status, ["open", "deferred"])
      : filters.status ? eq(declinedWorkRecommendationsTable.status, filters.status) : undefined,
    filters.priority ? eq(declinedWorkRecommendationsTable.priority, filters.priority) : undefined,
    filters.assignedToId ? eq(declinedWorkRecommendationsTable.assignedToId, filters.assignedToId) : undefined,
    filters.createdById ? eq(repairOrdersTable.createdById, filters.createdById) : undefined,
  ].filter(Boolean);
  const rows = await db.select({
    id: declinedWorkRecommendationsTable.id,
    sourceApprovalItemId: declinedWorkRecommendationsTable.sourceApprovalItemId,
    sourceEstimateItemId: declinedWorkRecommendationsTable.sourceEstimateItemId,
    sourceRevisionId: declinedWorkRecommendationsTable.sourceRevisionId,
    sourceRepairOrderId: declinedWorkRecommendationsTable.sourceRepairOrderId,
    customerId: declinedWorkRecommendationsTable.customerId,
    vehicleId: declinedWorkRecommendationsTable.vehicleId,
    description: declinedWorkRecommendationsTable.descriptionSnapshot,
    kind: declinedWorkRecommendationsTable.kind,
    originalQuantity: declinedWorkRecommendationsTable.originalQuantity,
    originalUnitPrice: declinedWorkRecommendationsTable.originalUnitPrice,
    originalQuotedAmount: declinedWorkRecommendationsTable.originalQuotedAmount,
    priceIncludesTaxSnapshot: declinedWorkRecommendationsTable.priceIncludesTaxSnapshot,
    originalMileage: declinedWorkRecommendationsTable.originalMileage,
    declinedAt: declinedWorkRecommendationsTable.declinedAt,
    priority: declinedWorkRecommendationsTable.priority,
    status: declinedWorkRecommendationsTable.status,
    assignedToId: declinedWorkRecommendationsTable.assignedToId,
    assignedToName: sql<string | null>`${employeesTable.firstName} || ' ' || ${employeesTable.lastName}`,
    nextFollowUpAt: declinedWorkRecommendationsTable.nextFollowUpAt,
    resolutionNote: declinedWorkRecommendationsTable.resolutionNote,
    carriedToRepairOrderId: declinedWorkRecommendationsTable.carriedToRepairOrderId,
    carriedToRevisionId: declinedWorkRecommendationsTable.carriedToRevisionId,
    customerName: sql<string>`${customersTable.firstName} || ' ' || ${customersTable.lastName}`,
    vehicleYear: vehiclesTable.year,
    vehicleMake: vehiclesTable.make,
    vehicleModel: vehiclesTable.model,
    sourceOrderNumber: repairOrdersTable.orderNumber,
    sourceCreatedAt: estimateRevisionsTable.createdAt,
  }).from(declinedWorkRecommendationsTable)
    .innerJoin(repairOrdersTable, eq(repairOrdersTable.id, declinedWorkRecommendationsTable.sourceRepairOrderId))
    .innerJoin(customersTable, eq(customersTable.id, declinedWorkRecommendationsTable.customerId))
    .innerJoin(vehiclesTable, eq(vehiclesTable.id, declinedWorkRecommendationsTable.vehicleId))
    .innerJoin(estimateRevisionsTable, eq(estimateRevisionsTable.id, declinedWorkRecommendationsTable.sourceRevisionId))
    .leftJoin(employeesTable, eq(employeesTable.id, declinedWorkRecommendationsTable.assignedToId))
    .where(where.length ? and(...where as any[]) : undefined)
    .orderBy(asc(declinedWorkRecommendationsTable.nextFollowUpAt), desc(declinedWorkRecommendationsTable.declinedAt))
    .limit(Math.min(100, Math.max(1, filters.limit ?? 50)))
    .offset(Math.max(0, filters.offset ?? 0));
  return rows;
}

export async function getDeclinedWorkHistory(recommendationId: number) {
  return db.select({
    id: declinedWorkEventsTable.id,
    actorId: declinedWorkEventsTable.actorId,
    eventType: declinedWorkEventsTable.eventType,
    payload: declinedWorkEventsTable.payload,
    occurredAt: declinedWorkEventsTable.occurredAt,
  }).from(declinedWorkEventsTable)
    .where(eq(declinedWorkEventsTable.recommendationId, recommendationId))
    .orderBy(desc(declinedWorkEventsTable.occurredAt));
}

export async function updateDeclinedWork(recommendationId: number, input: {
  status?: Exclude<DeclinedWorkStatus, "carried_forward">;
  priority?: DeclinedWorkPriority;
  assignedToId?: number | null;
  nextFollowUpAt?: Date | string | null;
  resolutionNote?: string | null;
}, actorId: number) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(declinedWorkRecommendationsTable)
      .where(eq(declinedWorkRecommendationsTable.id, recommendationId)).for("update");
    if (!row) throw new WorkflowError("Recommendation not found", 404);
    if (row.status === "carried_forward") throw new WorkflowError("A carried-forward recommendation cannot be edited", 409);
    const status = input.status ?? row.status;
    if (status === "deferred" && input.nextFollowUpAt === undefined && !row.nextFollowUpAt) {
      throw new WorkflowError("Set a follow-up date before deferring this recommendation");
    }
    const nextFollowUpAt = input.nextFollowUpAt === undefined ? row.nextFollowUpAt : timestamp(input.nextFollowUpAt, "follow-up date") ?? null;
    const resolutionNote = input.resolutionNote === undefined ? row.resolutionNote : input.resolutionNote?.trim() || null;
    if (["completed_elsewhere", "superseded", "closed"].includes(status) && !resolutionNote) {
      throw new WorkflowError("Add a note explaining how this recommendation was resolved");
    }
    const patch = {
      status,
      priority: input.priority ?? row.priority,
      assignedToId: input.assignedToId === undefined ? row.assignedToId : input.assignedToId,
      nextFollowUpAt,
      resolutionNote: status === "open" || status === "deferred" ? null : resolutionNote,
      updatedAt: new Date(),
    };
    const [updated] = await tx.update(declinedWorkRecommendationsTable).set(patch)
      .where(eq(declinedWorkRecommendationsTable.id, recommendationId)).returning();
    const eventType = status !== row.status
      ? status === "open" ? "reopened"
        : status === "deferred" ? "deferred"
          : status
      : "updated";
    await tx.insert(declinedWorkEventsTable).values({
      recommendationId,
      actorId,
      eventType,
      payload: { fromStatus: row.status, toStatus: status, priority: patch.priority, assignedToId: patch.assignedToId, nextFollowUpAt, resolutionNote },
    });
    return updated;
  });
}

export async function carryForwardDeclinedWork(input: {
  targetRepairOrderId: number;
  recommendationIds: number[];
  items: Array<{ recommendationId: number; quantity: string | number; unitPrice: string | number; priceIncludesTax?: boolean }>;
}, actorId: number) {
  if (!Number.isSafeInteger(input.targetRepairOrderId) || input.targetRepairOrderId <= 0 ||
      !input.recommendationIds.length || new Set(input.recommendationIds).size !== input.recommendationIds.length) {
    throw new WorkflowError("Choose a repair order and one or more unique recommendations");
  }
  if (input.items.length !== input.recommendationIds.length ||
      input.items.some((item) => !input.recommendationIds.includes(item.recommendationId))) {
    throw new WorkflowError("Repriced lines must match the selected recommendations");
  }
  return db.transaction(async (tx) => {
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, input.targetRepairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Target repair order not found", 404);
    if (ro.status === "completed" || ro.status === "cancelled") throw new WorkflowError("Choose an open repair order for the return visit", 409);
    const recommendations = await tx.select().from(declinedWorkRecommendationsTable)
      .where(inArray(declinedWorkRecommendationsTable.id, input.recommendationIds)).for("update");
    if (recommendations.length !== input.recommendationIds.length) throw new WorkflowError("One or more recommendations were not found", 404);
    if (recommendations.some((item) => item.status === "carried_forward" || ["completed_elsewhere", "superseded", "closed"].includes(item.status))) {
      throw new WorkflowError("A selected recommendation is no longer available to carry forward", 409);
    }
    if (recommendations.some((item) => item.customerId !== ro.customerId || item.vehicleId !== ro.vehicleId)) {
      throw new WorkflowError("Recommendations and the target repair order must belong to the same customer and vehicle", 422);
    }
    const itemsByRecommendation = new Map(input.items.map((item) => [item.recommendationId, item]));
    const lines = recommendations.map((recommendation, index) => {
      const repriced = itemsByRecommendation.get(recommendation.id)!;
      const currentQuantity = repriced.quantity;
      return {
        recommendation,
        position: index + 1,
        kind: recommendation.kind,
        description: recommendation.descriptionSnapshot,
        quantity: quantity(milli(currentQuantity)),
        unitPrice: money(cents(repriced.unitPrice)),
        priceIncludesTax: repriced.priceIncludesTax ?? recommendation.priceIncludesTaxSnapshot,
      };
    });
    if (lines.some((item) => milli(item.quantity) <= 0n || cents(item.unitPrice) < 0n ||
        (item.priceIncludesTax && item.kind !== "part"))) {
      throw new WorkflowError("Enter a positive quantity and a valid non-negative current price");
    }
    const [[customer], [vehicle], [maxRevision], existingDrafts] = await Promise.all([
      tx.select().from(customersTable).where(eq(customersTable.id, ro.customerId)),
      tx.select().from(vehiclesTable).where(eq(vehiclesTable.id, ro.vehicleId)),
      tx.select({ max: sql<number>`coalesce(max(${estimateRevisionsTable.revisionNo}), 0)::int` }).from(estimateRevisionsTable).where(eq(estimateRevisionsTable.repairOrderId, ro.id)),
      tx.select({ id: estimateRevisionsTable.id }).from(estimateRevisionsTable)
        .where(and(eq(estimateRevisionsTable.repairOrderId, ro.id), eq(estimateRevisionsTable.status, "draft"))),
    ]);
    if (!customer || !vehicle || vehicle.customerId !== customer.id) throw new WorkflowError("Repair order references an invalid customer or vehicle", 409);
    const draftIds = existingDrafts.map((draft) => draft.id);
    const existingItems = draftIds.length
      ? await tx.select({ kind: estimateItemsTable.kind, description: estimateItemsTable.description }).from(estimateItemsTable).where(inArray(estimateItemsTable.estimateRevisionId, draftIds))
      : [];
    const normalized = (value: string) => value.trim().toLocaleLowerCase("en-US").replace(/\s+/g, " ");
    const seen = new Set(existingItems.map((item) => `${item.kind}:${normalized(item.description)}`));
    for (const item of lines) {
      const key = `${item.kind}:${normalized(item.description)}`;
      if (seen.has(key)) throw new WorkflowError(`“${item.description}” is already in a draft for this repair order. Review it there instead of adding a duplicate.`, 409);
      seen.add(key);
    }
    const taxRateBps = customer.taxExempt ? 0 : 850;
    const [revision] = await tx.insert(estimateRevisionsTable).values({
      repairOrderId: ro.id,
      revisionNo: maxRevision.max + 1,
      kind: "estimate",
      taxRateBps,
      customerSnapshot: snapshot(customer, vehicle).customer,
      vehicleSnapshot: snapshot(customer, vehicle).vehicle,
      createdById: actorId,
    }).returning();
    const totals = calculateInvoiceTotals(lines.map((item) => ({
      quantityMilli: milli(item.quantity), unitPriceCents: cents(item.unitPrice), kind: item.kind, taxable: !item.priceIncludesTax,
    })), BigInt(taxRateBps), customer.taxExempt === true);
    const [savedRevision] = await tx.update(estimateRevisionsTable).set({
      subtotal: money(totals.subtotalCents), taxAmount: money(totals.taxCents), total: money(totals.totalCents),
      updatedAt: new Date(),
    }).where(eq(estimateRevisionsTable.id, revision.id)).returning();
    const savedItems = await tx.insert(estimateItemsTable).values(lines.map((item) => ({
      estimateRevisionId: revision.id, position: item.position, kind: item.kind,
      description: item.description, quantity: item.kind === "labor" ? "1.000" : item.quantity, unitPrice: item.unitPrice,
      priceIncludesTax: item.priceIncludesTax, unitCost: null, inventoryItemId: null, estimatedHours: item.kind === "labor" ? item.quantity : null,
    }))).returning();
    for (const [index, item] of lines.entries()) {
      const recommendation = item.recommendation;
      await tx.update(declinedWorkRecommendationsTable).set({
        status: "carried_forward", carriedToRepairOrderId: ro.id, carriedToRevisionId: revision.id, updatedAt: new Date(),
      }).where(eq(declinedWorkRecommendationsTable.id, recommendation.id));
      await tx.insert(declinedWorkEventsTable).values({
        recommendationId: recommendation.id,
        actorId,
        eventType: "carried_forward",
        payload: {
          sourceEstimateItemId: recommendation.sourceEstimateItemId,
          targetRepairOrderId: ro.id,
          targetRevisionId: revision.id,
          targetEstimateItemId: savedItems[index]?.id,
          priorUnitPrice: recommendation.originalUnitPrice,
          currentUnitPrice: item.unitPrice,
          priceIncludesTax: item.priceIncludesTax,
          priorQuantity: recommendation.originalQuantity,
          currentQuantity: item.quantity,
        },
      });
    }
    await event(tx, ro.id, "estimate_created", actorId, {
      revisionId: revision.id,
      carriedRecommendationIds: recommendations.map((item) => item.id),
    });
    return { revision: savedRevision, items: savedItems };
  });
}

export async function performWorkItem(workItemId: number, actorId: number, managerOverride = false) {
  return db.transaction(async (tx) => {
    const [work] = await tx.select().from(repairOrderWorkItemsTable).where(eq(repairOrderWorkItemsTable.id, workItemId)).for("update");
    if (!work) throw new WorkflowError("Work item not found", 404);
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, work.repairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Repair order not found", 409);
    if (!managerOverride && ro.assignedToId !== actorId) throw new WorkflowError("Only the assigned technician may perform this work", 403);
    if (work.status === "performed") return work;
    if (work.status !== "authorized") throw new WorkflowError("Only authorized work can be performed", 409);
    if (work.kind === "part") {
      const source = await tx.select({ inventoryItemId: estimateItemsTable.inventoryItemId }).from(estimateItemsTable).where(eq(estimateItemsTable.id, work.sourceEstimateItemId)).for("update");
      if (source[0]?.inventoryItemId) {
        const [inventory] = await tx.select().from(inventoryTable).where(eq(inventoryTable.id, source[0].inventoryItemId)).for("update");
        const units = Number(milli(work.quantity) / 1000n);
        if (!inventory || inventory.quantity < units) throw new WorkflowError("Insufficient inventory", 409);
        await tx.insert(stockMovementsTable).values({ inventoryId: inventory.id, delta: -units, reason: "ro_consumed", workItemId, referenceTable: "repair_order_work_items", referenceId: work.repairOrderId, referenceLineId: workItemId, unitCost: work.unitCost, createdById: actorId });
        await tx.update(inventoryTable).set({ quantity: inventory.quantity - units, updatedAt: new Date() }).where(eq(inventoryTable.id, inventory.id));
      }
    }
    const [updated] = await tx.update(repairOrderWorkItemsTable).set({ status: "performed", performedAt: new Date(), performedById: actorId }).where(eq(repairOrderWorkItemsTable.id, workItemId)).returning();
    if (ro.status === "authorized") {
      await tx.update(repairOrdersTable).set({ status: "in_progress", version: ro.version + 1, updatedAt: new Date() }).where(eq(repairOrdersTable.id, ro.id));
      await event(tx, ro.id, "status_changed", actorId, { from: "authorized", to: "in_progress", workItemId });
    }
    await event(tx, work.repairOrderId, "work_performed", actorId, { workItemId });
    return updated;
  });
}

export async function completeRepairOrder(repairOrderId: number, actorId: number) {
  return db.transaction(async (tx) => {
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Repair order not found", 404);
    const [pending, work] = await Promise.all([
      tx.select({ id: estimateRevisionsTable.id }).from(estimateRevisionsTable).where(and(eq(estimateRevisionsTable.repairOrderId, repairOrderId), eq(estimateRevisionsTable.status, "sent"))),
      tx.select({ status: repairOrderWorkItemsTable.status }).from(repairOrderWorkItemsTable).where(eq(repairOrderWorkItemsTable.repairOrderId, repairOrderId)),
    ]);
    if (pending.length || !work.length || work.some((item) => item.status === "authorized") || !work.some((item) => item.status === "performed")) throw new WorkflowError("All authorized work must be performed or voided and at least one item performed", 409);
    if (!canTransitionRepairOrder(ro.status, "completed")) throw new WorkflowError("Repair order cannot be completed", 409);
    const [updated] = await tx.update(repairOrdersTable).set({ status: "completed", completedAt: new Date(), version: ro.version + 1, updatedAt: new Date() }).where(eq(repairOrdersTable.id, repairOrderId)).returning();
    await event(tx, repairOrderId, "ro_completed", actorId);
    return updated;
  });
}

export async function cancelRepairOrder(repairOrderId: number, reason: string, actorId: number) {
  if (!reason.trim()) throw new WorkflowError("Cancellation reason is required");
  return db.transaction(async (tx) => {
    const [ro] = await tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId)).for("update");
    if (!ro) throw new WorkflowError("Repair order not found", 404);
    const [invoice] = await tx.select({ id: invoicesTable.id }).from(invoicesTable).where(eq(invoicesTable.repairOrderId, repairOrderId)).for("update");
    if (ro.status === "completed" || invoice) throw new WorkflowError("Completed or invoiced repair orders cannot be cancelled", 409);
    if (!canTransitionRepairOrder(ro.status, "cancelled")) throw new WorkflowError("Repair order cannot be cancelled", 409);
    const [updated] = await tx.update(repairOrdersTable).set({ status: "cancelled", cancelledAt: new Date(), cancellationReason: reason.trim(), version: ro.version + 1, updatedAt: new Date() }).where(eq(repairOrdersTable.id, repairOrderId)).returning();
    await event(tx, repairOrderId, "cancelled", actorId, { reason: reason.trim() });
    return updated;
  });
}

async function recomputeInvoice(tx: Tx, invoice: typeof invoicesTable.$inferSelect) {
  const ledger = await tx.select().from(paymentsTable).where(eq(paymentsTable.invoiceId, invoice.id));
  const successful = ledger.filter((payment) => payment.status === "succeeded").reduce((sum, payment) => sum + cents(payment.amount), 0n);
  const reversed = ledger.filter((payment) => payment.parentPaymentId != null && (payment.status === "refunded" || payment.status === "void")).reduce((sum, payment) => sum + cents(payment.amount), 0n);
  const paid = successful - reversed;
  const balance = cents(invoice.total) - paid;
  const status = invoice.status === "void" ? "void" : paid >= cents(invoice.total) ? "paid" : paid > 0n ? "partially_paid" : "issued";
  const [updated] = await tx.update(invoicesTable).set({ amountPaid: money(paid), balance: money(balance < 0n ? 0n : balance), status, version: invoice.version + 1, updatedAt: new Date() }).where(eq(invoicesTable.id, invoice.id)).returning();
  return updated;
}

export async function createFinalInvoice(repairOrderId: number, actorId: number) {
  return db.transaction(async (tx) => {
    // Serialize the read-before-create sequence. A row lock alone cannot protect
    // the initially-empty invoice set when two finalization requests race.
    await tx.execute(sql`select pg_advisory_xact_lock(${repairOrderId})`);
    const [existing, [ro]] = await Promise.all([
      tx.select().from(invoicesTable).where(eq(invoicesTable.repairOrderId, repairOrderId)).for("update"),
      tx.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId)).for("update"),
    ]);
    if (existing[0]) return existing[0];
    if (!ro) throw new WorkflowError("Repair order not found", 404);
    if (ro.status !== "completed") throw new WorkflowError("Only completed repair orders may be invoiced", 409);
    const [work, [revision]] = await Promise.all([
      tx.select().from(repairOrderWorkItemsTable).where(and(eq(repairOrderWorkItemsTable.repairOrderId, repairOrderId), eq(repairOrderWorkItemsTable.status, "performed"))).orderBy(asc(repairOrderWorkItemsTable.position)),
      tx.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.repairOrderId, repairOrderId)).orderBy(desc(estimateRevisionsTable.revisionNo)).limit(1),
    ]);
    if (!work.length || !revision) throw new WorkflowError("Completed repair order has no performed work or revision", 409);
    await assertDiscountCodesAvailable(tx, work
      .filter((item) => item.kind === "discount")
      .map((item) => item.discountCode ?? ""));
    const [customer] = await tx.select().from(customersTable).where(eq(customersTable.id, ro.customerId));
    const taxExempt = customer?.taxExempt === true || revision.customerSnapshot?.taxExempt === true;
    const taxRateBps = taxExempt ? 0 : revision.taxRateBps;
    const totals = calculateInvoiceTotals(
      work.map((item) => ({ quantityMilli: milli(item.quantity), unitPriceCents: cents(item.unitPrice), kind: item.kind, taxable: !item.priceIncludesTax })),
      BigInt(taxRateBps),
      taxExempt,
    );
    const customerSnapshot = revision.customerSnapshot as Record<string, unknown>;
    const [invoice] = await tx.insert(invoicesTable).values({
      repairOrderId, invoiceNumber: `INV-${Date.now()}-${randomBytes(3).toString("hex")}`,
      customerSnapshot: revision.customerSnapshot,
      vehicleSnapshot: revision.vehicleSnapshot,
      taxRateBps,
      subtotal: money(totals.subtotalCents), taxAmount: money(totals.taxCents), total: money(totals.totalCents), balance: money(totals.totalCents),
      taxExempt,
      taxExemptNumber: customer?.taxExemptNumber ?? (customerSnapshot.taxExemptNumber as string | null | undefined) ?? null,
    }).returning();
    await tx.insert(invoiceItemsTable).values(work.map((item, index) => ({ invoiceId: invoice.id, sourceWorkItemId: item.id, position: index + 1, kind: item.kind, description: item.description, discountCode: item.discountCode, quantity: item.quantity, unitPrice: item.unitPrice, priceIncludesTax: item.priceIncludesTax, unitCost: item.unitCost, lineTotal: money(lineTotalCents({ quantityMilli: milli(item.quantity), unitPriceCents: cents(item.unitPrice), kind: item.kind })) })));
    await event(tx, repairOrderId, "invoice_created", actorId, { invoiceId: invoice.id });
    return invoice;
  });
}

export async function issueInvoice(invoiceId: number, actorId: number) {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 404);
    if (invoice.status === "issued" || invoice.status === "partially_paid" || invoice.status === "paid") return invoice;
    if (invoice.status !== "draft") throw new WorkflowError("Invoice cannot be issued", 409);
    const [updated] = await tx.update(invoicesTable).set({ status: "issued", publicToken: invoice.publicToken ?? randomBytes(32).toString("base64url"), issuedAt: new Date(), issuedById: actorId, version: invoice.version + 1, updatedAt: new Date() }).where(eq(invoicesTable.id, invoiceId)).returning();
    await event(tx, invoice.repairOrderId, "invoice_issued", actorId, { invoiceId });
    return updated;
  });
}

export async function voidInvoice(invoiceId: number, reason: string, actorId: number) {
  if (!reason.trim()) throw new WorkflowError("Void reason is required");
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 404);
    if (invoice.status === "void") return invoice;
    const payments = await tx.select().from(paymentsTable).where(eq(paymentsTable.invoiceId, invoiceId));
    const net = payments.filter((p) => p.status === "succeeded").reduce((s, p) => s + cents(p.amount), 0n) - payments.filter((p) => p.parentPaymentId != null && (p.status === "refunded" || p.status === "void")).reduce((s, p) => s + cents(p.amount), 0n);
    if (net > 0n) throw new WorkflowError("Succeeded payments must be fully reversed before voiding", 409);
    const [updated] = await tx.update(invoicesTable).set({ status: "void", voidedAt: new Date(), voidedById: actorId, voidReason: reason.trim(), version: invoice.version + 1, updatedAt: new Date() }).where(eq(invoicesTable.id, invoiceId)).returning();
    await event(tx, invoice.repairOrderId, "invoice_voided", actorId, { invoiceId, reason: reason.trim() });
    return updated;
  });
}

export async function recordPayment(input: { invoiceId: number; amount: string | number; method: string; attemptKey: string; idempotencyKey: string; processor?: string | null; processorPaymentId?: string | null; referenceNumber?: string | null; pending?: boolean }, actorId: number) {
  if (!input.idempotencyKey || !input.attemptKey || !input.method) throw new WorkflowError("Idempotency-Key, attemptKey, and method are required");
  const amount = cents(input.amount); if (amount <= 0n) throw new WorkflowError("Payment amount must be positive");
  const requestHash = createHash("sha256").update(JSON.stringify({ ...input, amount: money(amount) })).digest("hex");
  return db.transaction(async (tx) => {
    const scope = `payment:${input.invoiceId}`;
    // Prevent concurrent inserts for the same idempotency key from surfacing a
    // database unique-violation instead of replaying the first response.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope}), hashtext(${input.idempotencyKey}))`);
    const [key] = await tx.select().from(idempotencyKeysTable).where(and(eq(idempotencyKeysTable.scope, scope), eq(idempotencyKeysTable.key, input.idempotencyKey))).for("update");
    if (key) {
      if (key.requestHash !== requestHash) throw new WorkflowError("Idempotency key was reused with a different request", 409);
      if (key.responseBody) return key.responseBody;
    } else await tx.insert(idempotencyKeysTable).values({ scope, key: input.idempotencyKey, requestHash });
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, input.invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 404);
    const [attempt] = await tx.select().from(paymentsTable).where(and(eq(paymentsTable.invoiceId, input.invoiceId), eq(paymentsTable.attemptKey, input.attemptKey))).for("update");
    if (attempt) {
      const body = { payment: attempt, invoice };
      await tx.update(idempotencyKeysTable).set({ responseStatus: 200, responseBody: body, completedAt: new Date() }).where(and(eq(idempotencyKeysTable.scope, scope), eq(idempotencyKeysTable.key, input.idempotencyKey)));
      return body;
    }
    if (!["issued", "partially_paid"].includes(invoice.status)) throw new WorkflowError("Payments require an issued invoice with a balance", 409);
    if (amount > cents(invoice.balance)) throw new WorkflowError("Payment exceeds invoice balance", 409);
    const status = input.pending ? "pending" : "succeeded";
    const [payment] = await tx.insert(paymentsTable).values({ invoiceId: input.invoiceId, amount: money(amount), status, method: input.method, processor: input.processor ?? null, processorPaymentId: input.processorPaymentId ?? null, attemptKey: input.attemptKey, idempotencyKey: input.idempotencyKey, referenceNumber: input.referenceNumber ?? null, processedAt: status === "succeeded" ? new Date() : null }).returning();
    const updated = status === "succeeded" ? await recomputeInvoice(tx, invoice) : invoice;
    const body = { payment, invoice: updated };
    await tx.update(idempotencyKeysTable).set({ responseStatus: 201, responseBody: body, completedAt: new Date() }).where(and(eq(idempotencyKeysTable.scope, scope), eq(idempotencyKeysTable.key, input.idempotencyKey)));
    await event(tx, invoice.repairOrderId, status === "succeeded" ? "payment_recorded" : "note_added", actorId, { invoiceId: invoice.id, paymentId: payment.id });
    return body;
  });
}

/** Called only after a verified processor event has been durably deduplicated. */
export async function finalizeProcessorPayment(paymentId: number, terminal: "succeeded" | "failed" | "void", processorEventId: string, failureReason?: string | null) {
  return db.transaction(async (tx) => {
    const [payment] = await tx.select().from(paymentsTable).where(eq(paymentsTable.id, paymentId)).for("update");
    if (!payment) throw new WorkflowError("Payment not found", 404);
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, payment.invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 409);
    if (payment.status === terminal) return { payment, invoice };
    if (payment.status !== "pending") throw new WorkflowError("Final payment rows cannot be changed", 409);
    const [updated] = await tx.update(paymentsTable).set({ status: terminal, processorEventId, failureReason: terminal === "failed" ? failureReason ?? "Processor declined payment" : null, processedAt: new Date(), voidedAt: terminal === "void" ? new Date() : null }).where(eq(paymentsTable.id, paymentId)).returning();
    const updatedInvoice = terminal === "succeeded" ? await recomputeInvoice(tx, invoice) : invoice;
    await event(tx, invoice.repairOrderId, terminal === "succeeded" ? "payment_recorded" : "payment_failed", null, { invoiceId: invoice.id, paymentId, processorEventId });
    return { payment: updated, invoice: updatedInvoice };
  });
}

/** Reconcile a verified provider result into the immutable payment ledger. */
export async function reconcileProcessorPayment(input: {
  invoiceId: number; amount: string | number; processor: string; processorPaymentId: string;
  processorEventId: string; method: string; status: "pending" | "succeeded" | "failed"; failureReason?: string | null;
}) {
  const amount = cents(input.amount);
  if (amount <= 0n) throw new WorkflowError("Processor payment amount must be positive");
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, input.invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 404);
    const [existing] = await tx.select().from(paymentsTable).where(and(
      eq(paymentsTable.processor, input.processor), eq(paymentsTable.processorPaymentId, input.processorPaymentId),
    )).for("update");
    if (existing) {
      if (existing.invoiceId !== invoice.id || cents(existing.amount) !== amount) throw new WorkflowError("Processor payment does not match its invoice", 409);
      if (existing.status === "pending" && input.status !== "pending") {
        const [payment] = await tx.update(paymentsTable).set({
          status: input.status, processorEventId: input.processorEventId,
          failureReason: input.status === "failed" ? input.failureReason ?? "Processor declined payment" : null,
          processedAt: new Date(),
        }).where(eq(paymentsTable.id, existing.id)).returning();
        return { payment, invoice: input.status === "succeeded" ? await recomputeInvoice(tx, invoice) : invoice };
      }
      return { payment: existing, invoice };
    }
    if ((input.status === "succeeded" || input.status === "pending") && amount > cents(invoice.balance)) throw new WorkflowError("Processor payment exceeds invoice balance", 409);
    const [payment] = await tx.insert(paymentsTable).values({
      invoiceId: invoice.id, amount: money(amount), status: input.status, method: input.method,
      processor: input.processor, processorPaymentId: input.processorPaymentId, processorEventId: input.processorEventId,
      attemptKey: `processor:${input.processor}:${input.processorPaymentId}`,
      failureReason: input.status === "failed" ? input.failureReason ?? "Processor declined payment" : null,
      processedAt: input.status === "pending" ? null : new Date(),
    }).returning();
    return { payment, invoice: input.status === "succeeded" ? await recomputeInvoice(tx, invoice) : invoice };
  });
}

/** Records a completed provider refund as a new reversal entry; originals remain immutable. */
export async function reconcileProcessorRefund(input: {
  processor: string; processorPaymentId: string; refundId: string; eventId: string; amount: string | number; reason?: string | null;
}) {
  const amount = cents(input.amount);
  if (amount <= 0n) throw new WorkflowError("Processor refund amount must be positive");
  return db.transaction(async (tx) => {
    const [parent] = await tx.select().from(paymentsTable).where(and(eq(paymentsTable.processor, input.processor), eq(paymentsTable.processorPaymentId, input.processorPaymentId))).for("update");
    if (!parent) throw new WorkflowError("Processor refund has no local payment", 404);
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, parent.invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 409);
    const [existing] = await tx.select().from(paymentsTable).where(and(eq(paymentsTable.processor, input.processor), eq(paymentsTable.processorPaymentId, input.refundId))).for("update");
    if (existing) return { payment: existing, invoice };
    if (parent.status !== "succeeded") throw new WorkflowError("Only succeeded payments may be refunded", 409);
    const reversals = await tx.select().from(paymentsTable).where(eq(paymentsTable.parentPaymentId, parent.id));
    if (amount + reversals.filter((p) => p.status === "refunded" || p.status === "void").reduce((total, p) => total + cents(p.amount), 0n) > cents(parent.amount)) throw new WorkflowError("Refund exceeds payment", 409);
    const [payment] = await tx.insert(paymentsTable).values({
      invoiceId: parent.invoiceId, amount: money(amount), status: "refunded", method: parent.method, processor: input.processor,
      processorPaymentId: input.refundId, processorEventId: input.eventId, parentPaymentId: parent.id,
      attemptKey: `refund:${input.processor}:${input.refundId}`, failureReason: input.reason ?? null, refundedAt: new Date(), processedAt: new Date(),
    }).returning();
    return { payment, invoice: await recomputeInvoice(tx, invoice) };
  });
}

export async function reversePayment(paymentId: number, kind: "refunded" | "void", amountInput: string | number, reason: string, actorId: number) {
  const amount = cents(amountInput);
  if (amount <= 0n || !reason.trim()) throw new WorkflowError("Positive reversal amount and reason are required");
  return db.transaction(async (tx) => {
    const [parent] = await tx.select().from(paymentsTable).where(eq(paymentsTable.id, paymentId)).for("update");
    if (!parent) throw new WorkflowError("Payment not found", 404);
    if (parent.status !== "succeeded") throw new WorkflowError("Only succeeded payments can be reversed", 409);
    const [invoice] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, parent.invoiceId)).for("update");
    if (!invoice) throw new WorkflowError("Invoice not found", 409);
    const reversals = await tx.select().from(paymentsTable).where(eq(paymentsTable.parentPaymentId, paymentId));
    const alreadyReversed = reversals.filter((p) => p.status === "refunded" || p.status === "void").reduce((sum, payment) => sum + cents(payment.amount), 0n);
    if (amount + alreadyReversed > cents(parent.amount)) throw new WorkflowError("Reversal exceeds original payment", 409);
    const [reversal] = await tx.insert(paymentsTable).values({
      invoiceId: parent.invoiceId, amount: money(amount), status: kind, method: parent.method, processor: parent.processor,
      parentPaymentId: parent.id, attemptKey: `${kind}:${parent.id}:${randomBytes(12).toString("hex")}`,
      failureReason: reason.trim(), refundedAt: kind === "refunded" ? new Date() : null, voidedAt: kind === "void" ? new Date() : null, processedAt: new Date(),
    }).returning();
    const updatedInvoice = await recomputeInvoice(tx, invoice);
    await event(tx, invoice.repairOrderId, kind === "refunded" ? "payment_refunded" : "payment_voided", actorId, { invoiceId: invoice.id, paymentId: parent.id, reversalId: reversal.id, reason: reason.trim() });
    return { payment: reversal, invoice: updatedInvoice };
  });
}

/** The aggregate used by repair-order detail screens and workflow APIs. */
export async function getRepairOrderWorkflow(repairOrderId: number) {
  const [repairOrder] = await db.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId));
  if (!repairOrder) throw new WorkflowError("Repair order not found", 404);
  const revisions = await db.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.repairOrderId, repairOrderId)).orderBy(asc(estimateRevisionsTable.revisionNo));
  const revisionIds = revisions.map((revision) => revision.id);
  const items = revisionIds.length ? await db.select().from(estimateItemsTable).where(inArray(estimateItemsTable.estimateRevisionId, revisionIds)).orderBy(asc(estimateItemsTable.position)) : [];
  const approvals = revisionIds.length ? await db.select().from(estimateApprovalsTable).where(inArray(estimateApprovalsTable.estimateRevisionId, revisionIds)) : [];
  const approvalIds = approvals.map((approval) => approval.id);
  const approvalItems = approvalIds.length ? await db.select().from(estimateApprovalItemsTable).where(inArray(estimateApprovalItemsTable.approvalId, approvalIds)) : [];
  const [workItems, events, invoices] = await Promise.all([
    db.select().from(repairOrderWorkItemsTable).where(eq(repairOrderWorkItemsTable.repairOrderId, repairOrderId)).orderBy(asc(repairOrderWorkItemsTable.position)),
    db.select().from(repairOrderEventsTable).where(eq(repairOrderEventsTable.repairOrderId, repairOrderId)).orderBy(asc(repairOrderEventsTable.occurredAt)),
    db.select().from(invoicesTable).where(eq(invoicesTable.repairOrderId, repairOrderId)),
  ]);
  const invoice = invoices[0];
  const invoiceItems = invoice ? await db.select().from(invoiceItemsTable).where(eq(invoiceItemsTable.invoiceId, invoice.id)).orderBy(asc(invoiceItemsTable.position)) : [];
  const payments = invoice ? await db.select().from(paymentsTable).where(eq(paymentsTable.invoiceId, invoice.id)) : [];
  return { repairOrder, revisions: revisions.map((revision) => ({ ...revision, items: items.filter((item) => item.estimateRevisionId === revision.id), approval: approvals.find((approval) => approval.estimateRevisionId === revision.id) ?? null })), approvalItems, workItems, invoice: invoice ? { ...invoice, items: invoiceItems, payments } : null, events };
}

export async function getCustomerUsedDiscountCodes(customerId: number): Promise<string[]> {
  const rows = await db.selectDistinct({ discountCode: invoiceItemsTable.discountCode })
    .from(invoiceItemsTable)
    .innerJoin(invoicesTable, eq(invoicesTable.id, invoiceItemsTable.invoiceId))
    .innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId))
    .where(and(
      eq(repairOrdersTable.customerId, customerId),
      eq(invoiceItemsTable.kind, "discount"),
      inArray(invoicesTable.status, ["issued", "partially_paid", "paid"]),
      sql`${invoiceItemsTable.discountCode} IS NOT NULL`,
    ));
  return [...new Set(rows.map((row) => row.discountCode?.trim().toUpperCase()).filter((code): code is string => Boolean(code)))].sort();
}

export async function getDiscountCodePolicyStatuses() {
  return db.select({
    code: discountCodePoliciesTable.code,
    expiresOn: discountCodePoliciesTable.expiresOn,
    redemptionLimit: discountCodePoliciesTable.redemptionLimit,
    redeemedCount: sql<number>`count(distinct ${invoicesTable.id}) FILTER (WHERE ${invoicesTable.status} IN ('issued', 'partially_paid', 'paid'))::int`,
    reservedCount: sql<number>`count(distinct ${invoicesTable.id}) FILTER (WHERE ${invoicesTable.status} = 'draft')::int`,
  }).from(discountCodePoliciesTable)
    .leftJoin(invoiceItemsTable, and(
      eq(invoiceItemsTable.kind, "discount"),
      sql`upper(trim(${invoiceItemsTable.discountCode})) = ${discountCodePoliciesTable.code}`,
    ))
    .leftJoin(invoicesTable, and(
      eq(invoicesTable.id, invoiceItemsTable.invoiceId),
      sql`${invoicesTable.status} <> 'void'`,
    ))
    .groupBy(discountCodePoliciesTable.code, discountCodePoliciesTable.expiresOn, discountCodePoliciesTable.redemptionLimit)
    .orderBy(asc(discountCodePoliciesTable.code));
}