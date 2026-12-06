import {
  db, calculateInvoiceTotals, customerCategoriesTable, customersTable, employeesTable, estimateItemsTable,
  estimateRevisionsTable, inventoryTable, laborPricingRulesTable, lineTotalCents,
  partsPricingRulesTable, repairOrdersTable, shopSettingsTable,
} from "@workspace/db";
import { asc, eq, inArray } from "drizzle-orm";
import { WorkflowError } from "./workflow-error.js";

type Item = typeof estimateItemsTable.$inferSelect;
type PartsRule = typeof partsPricingRulesTable.$inferSelect;
type LaborRule = typeof laborPricingRulesTable.$inferSelect;
type Category = {
  id: number;
  name: string;
  laborRate: string;
  partsMarkup: string;
  minimumMarginPct: string;
} | undefined;
export type PricingContext = {
  revision: typeof estimateRevisionsTable.$inferSelect;
  repairOrder: typeof repairOrdersTable.$inferSelect;
  category: Category;
  assignedHourlyRate: string | null;
  shopLaborCostRate: string | null;
  items: Item[];
  partsRules: PartsRule[];
  laborRules: LaborRule[];
  inventoryCosts: Map<number, string>;
};

const cents = (value: unknown): bigint => {
  const text = String(value ?? "0").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new WorkflowError("Invalid estimate cost or price");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
};
const milli = (value: unknown): bigint => {
  const text = String(value ?? "0").trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) throw new WorkflowError("Invalid estimate quantity");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 1000n + BigInt((fraction + "000").slice(0, 3));
};
const money = (value: bigint) => {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
};
const roundDiv = (n: bigint, d: bigint) => n < 0n ? -((-n + d / 2n) / d) : (n + d / 2n) / d;
const percentBps = (value: unknown) => {
  const text = String(value ?? "0");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
};
const currentDate = () => new Date().toISOString().slice(0, 10);

async function loadPricingContext(revisionId: number): Promise<PricingContext> {
  const [revision] = await db.select().from(estimateRevisionsTable).where(eq(estimateRevisionsTable.id, revisionId));
  if (!revision) throw new WorkflowError("Estimate revision not found", 404);
  const [repairOrder] = await db.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, revision.repairOrderId));
  if (!repairOrder) throw new WorkflowError("Repair order not found", 404);
  const [customer] = await db.select({ categoryId: customersTable.categoryId }).from(customersTable)
    .where(eq(customersTable.id, repairOrder.customerId));
  const [category] = customer?.categoryId
    ? await db.select({
        id: customerCategoriesTable.id,
        name: customerCategoriesTable.name,
        laborRate: customerCategoriesTable.laborRate,
        partsMarkup: customerCategoriesTable.partsMarkup,
        minimumMarginPct: customerCategoriesTable.minimumMarginPct,
      }).from(customerCategoriesTable)
        .where(eq(customerCategoriesTable.id, customer.categoryId))
    : [];
  const [assignedTech] = repairOrder.assignedToId
    ? await db.select({ hourlyRate: employeesTable.hourlyRate }).from(employeesTable).where(eq(employeesTable.id, repairOrder.assignedToId))
    : [];
  const [shopSettings] = await db.select({ laborRate: shopSettingsTable.laborRate }).from(shopSettingsTable).limit(1);
  const items = await db.select().from(estimateItemsTable)
    .where(eq(estimateItemsTable.estimateRevisionId, revisionId)).orderBy(asc(estimateItemsTable.position));
  const categoryId = category?.id;
  const [partsRules, laborRules] = categoryId
    ? await Promise.all([
        db.select().from(partsPricingRulesTable).where(eq(partsPricingRulesTable.categoryId, categoryId)),
        db.select().from(laborPricingRulesTable).where(eq(laborPricingRulesTable.categoryId, categoryId)),
      ])
    : [[], []];
  const inventoryIds = [...new Set(items.map((item) => item.inventoryItemId).filter((id): id is number => id !== null))];
  const inventoryRows = inventoryIds.length
    ? await db.select({ id: inventoryTable.id, costPrice: inventoryTable.costPrice })
        .from(inventoryTable).where(inArray(inventoryTable.id, inventoryIds))
    : [];
  return {
    revision,
    repairOrder,
    category,
    assignedHourlyRate: assignedTech?.hourlyRate ?? null,
    shopLaborCostRate: shopSettings?.laborRate ?? null,
    items,
    partsRules,
    laborRules,
    inventoryCosts: new Map(inventoryRows.map((row) => [row.id, row.costPrice])),
  };
}

function active(date: string, from: string, to: string | null) {
  return from <= date && (to === null || date < to);
}

export function evaluateEstimatePricing(context: PricingContext, pricingDate = currentDate()) {
  const { category, revision } = context;
  const lines = context.items.map((item) => {
    const inventoryCost = item.inventoryItemId ? context.inventoryCosts.get(item.inventoryItemId) : undefined;
    const unitCost = item.unitCost ?? inventoryCost ?? null;
    const partRule = item.kind === "part" && unitCost !== null && category
      ? context.partsRules.find((rule) =>
          active(pricingDate, rule.effectiveFrom, rule.effectiveTo) &&
          Number(unitCost) >= Number(rule.minCost) &&
          (rule.maxCostExclusive === null || Number(unitCost) < Number(rule.maxCostExclusive)),
        )
      : undefined;
    const laborRule = item.kind === "labor" && category
      ? context.laborRules.find((rule) => active(pricingDate, rule.effectiveFrom, rule.effectiveTo))
      : undefined;
    const markupPct = item.kind === "part" && category
      ? partRule?.markupPct ?? category.partsMarkup
      : null;
    const suggestedUnitPrice = item.kind === "part" && unitCost !== null && markupPct !== null
      ? money(roundDiv(cents(unitCost) * (10_000n + percentBps(markupPct)), 10_000n))
      : item.kind === "labor" && category
        ? laborRule?.hourlyRate ?? category.laborRate
        : null;
    const estimatedUnitCost = item.kind === "labor"
      ? item.unitCost ?? context.assignedHourlyRate ?? context.shopLaborCostRate
      : unitCost;
    const costSource = item.unitCost !== null
      ? "saved_estimate_cost"
      : item.kind === "labor"
        ? context.assignedHourlyRate !== null
          ? "assigned_technician_rate"
          : context.shopLaborCostRate !== null
            ? "shop_fallback_rate"
            : "missing"
        : item.kind === "part" && inventoryCost !== undefined
          ? "inventory_cost"
          : estimatedUnitCost === null
            ? "missing"
            : "saved_estimate_cost";
    const quantityMilli = milli(item.quantity);
    const unitPriceCents = cents(item.unitPrice);
    const revenueCents = lineTotalCents({
      quantityMilli,
      unitPriceCents,
      kind: item.kind,
    });
    const costCents = estimatedUnitCost === null
      ? null
      : roundDiv(quantityMilli * cents(estimatedUnitCost), 1000n);
    const marginMinimumPct = Math.max(
      Number(category?.minimumMarginPct ?? 0),
      Number(partRule?.minimumMarginPct ?? 0),
      Number(laborRule?.minimumMarginPct ?? 0),
    );
    return {
      id: item.id,
      position: item.position,
      kind: item.kind,
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitCost: estimatedUnitCost,
      costSource,
      suggestedUnitPrice,
      pricingSource: partRule ? "parts_rule" : laborRule ? "labor_rule" : category && item.kind === "part" ? "category_markup" : category && item.kind === "labor" ? "category_labor_rate" : "current_price",
      partsRuleId: partRule?.id ?? null,
      laborRuleId: laborRule?.id ?? null,
      markupPct,
      minimumMarginPct: marginMinimumPct,
      priceIncludesTax: item.priceIncludesTax,
      revenueCents,
      costCents,
      estimatedCost: costCents === null ? null : money(costCents),
      missingCost: item.kind !== "discount" && revenueCents > 0n && costCents === null,
    };
  });

  const taxExempt = (revision.customerSnapshot as any)?.taxExempt === true;
  const taxRateBps = BigInt(taxExempt ? 0 : revision.taxRateBps);
  const netRevenueCents = lines.reduce((total, line) => {
    let revenue = line.revenueCents;
    if (line.kind === "part" && line.priceIncludesTax && !taxExempt && taxRateBps > 0n) {
      const inclusiveTax = roundDiv(line.revenueCents * taxRateBps, 10_000n + taxRateBps);
      revenue -= inclusiveTax;
    }
    return total + revenue;
  }, 0n);
  const knownCostCents = lines.reduce((total, line) => total + (line.costCents ?? 0n), 0n);
  const missingCosts = lines.filter((line) => line.missingCost);
  const projectedProfitCents = netRevenueCents - knownCostCents;
  const knownCostMarginPct = netRevenueCents > 0n
    ? Number(roundDiv(projectedProfitCents * 10_000n, netRevenueCents)) / 100
    : null;
  const marginComplete = missingCosts.length === 0;
  const projectedMarginPct = marginComplete ? knownCostMarginPct : null;
  const minimumMarginPct = Math.max(
    Number(category?.minimumMarginPct ?? 0),
    ...lines.map((line) => line.minimumMarginPct),
  );
  const belowMinimum = projectedMarginPct !== null && projectedMarginPct < minimumMarginPct;
  const invoiceTotals = calculateInvoiceTotals(
    context.items.map((item) => ({
      quantityMilli: milli(item.quantity),
      unitPriceCents: cents(item.unitPrice),
      kind: item.kind,
      taxable: !(item.kind === "part" && item.priceIncludesTax),
    })),
    BigInt(revision.taxRateBps),
    taxExempt,
  );
  return {
    revisionId: revision.id,
    category: category ? { id: category.id, name: category.name } : null,
    pricingDate,
    minimumMarginPct,
    netRevenue: money(netRevenueCents),
    knownCosts: money(knownCostCents),
    projectedGrossProfit: money(projectedProfitCents),
    projectedMarginPct,
    knownCostMarginPct,
    marginComplete,
    belowMinimum,
    missingCosts: missingCosts.map((line) => ({ position: line.position, kind: line.kind, description: line.description })),
    lines: lines.map(({ revenueCents: _r, costCents: _c, missingCost, ...line }) => ({
      ...line,
      missingCost,
    })),
    totals: {
      subtotal: money(invoiceTotals.subtotalCents),
      taxAmount: money(invoiceTotals.taxCents),
      total: money(invoiceTotals.totalCents),
    },
  };
}

export async function getEstimatePricingReview(revisionId: number) {
  const context = await loadPricingContext(revisionId);
  if (context.revision.status !== "draft") {
    return getHistoricalPricingSnapshot(revisionId, context.revision.status, context.revision.pricingSnapshot);
  }
  if (context.revision.pricingSnapshot) return context.revision.pricingSnapshot;
  return evaluateEstimatePricing(context);
}

export function getHistoricalPricingSnapshot(
  revisionId: number,
  status: string,
  pricingSnapshot: Record<string, unknown> | null,
) {
  if (status === "draft") return null;
  return pricingSnapshot ?? {
    revisionId,
    historicalSnapshotAvailable: false,
    message: "This estimate was sent before pricing review snapshots were available.",
  };
}

export async function applyEstimatePricing(revisionId: number, actorId: number) {
  return db.transaction(async (tx) => {
    const [revision] = await tx.select().from(estimateRevisionsTable)
      .where(eq(estimateRevisionsTable.id, revisionId)).for("update");
    if (!revision) throw new WorkflowError("Estimate revision not found", 404);
    if (revision.status !== "draft") throw new WorkflowError("Pricing can only be applied to a draft estimate", 409);
    const context = await loadPricingContext(revisionId);
    const before = evaluateEstimatePricing(context);
    const updates = context.items.map((item) => {
      const line = before.lines.find((row: any) => row.id === item.id) as any;
      if (!line || line.suggestedUnitPrice === null) return item;
      return {
        ...item,
        unitPrice: line.suggestedUnitPrice,
        unitCost: line.unitCost,
      };
    });
    for (const item of updates) {
      await tx.update(estimateItemsTable).set({
        unitPrice: String(item.unitPrice),
        unitCost: item.unitCost === null ? null : String(item.unitCost),
      }).where(eq(estimateItemsTable.id, item.id));
    }
    const totals = calculateInvoiceTotals(
      updates.map((item) => ({
        quantityMilli: milli(item.quantity),
        unitPriceCents: cents(item.unitPrice),
        kind: item.kind,
        taxable: !(item.kind === "part" && item.priceIncludesTax),
      })),
      BigInt(revision.taxRateBps),
      (revision.customerSnapshot as any)?.taxExempt === true,
    );
    const applied = evaluateEstimatePricing({ ...context, items: updates });
    const snapshot = {
      ...applied,
      appliedAt: new Date().toISOString(),
      appliedById: actorId,
      lines: applied.lines.map((line: any) => ({
        ...line,
        appliedUnitPrice: line.suggestedUnitPrice === null ? line.unitPrice : line.suggestedUnitPrice,
      })),
    };
    await tx.update(estimateRevisionsTable).set({
      subtotal: money(totals.subtotalCents),
      taxAmount: money(totals.taxCents),
      total: money(totals.totalCents),
      pricingSnapshot: snapshot,
      updatedAt: new Date(),
    }).where(eq(estimateRevisionsTable.id, revisionId));
    return { ...snapshot, items: updates };
  });
}

export async function snapshotEstimatePricing(revisionId: number) {
  const context = await loadPricingContext(revisionId);
  if (context.revision.pricingSnapshot) return context.revision.pricingSnapshot;
  return evaluateEstimatePricing(context);
}
