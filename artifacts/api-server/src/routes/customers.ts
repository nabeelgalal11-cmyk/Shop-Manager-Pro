import { Router } from "express";
import { db } from "@workspace/db";
import { customersTable, vehiclesTable, invoicesTable, invoiceItemsTable, repairOrdersTable, customerCategoriesTable } from "@workspace/db";
import { and, desc, eq, ilike, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { requirePermission } from "../lib/auth.js";
import { isValidTimeZone } from "../lib/outreach-policy.js";

const router: Router = Router();
router.use(requirePermission("customers", "view"));

router.get("/", async (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 20;
  const search = req.query.search as string | undefined;
  const offset = (page - 1) * limit;

  const whereClause = search
    ? or(
        ilike(customersTable.firstName, `%${search}%`),
        ilike(customersTable.lastName, `%${search}%`),
        ilike(customersTable.email, `%${search}%`),
        ilike(customersTable.phone, `%${search}%`)
      )
    : undefined;

  const [data, countResult] = await Promise.all([
    db.select().from(customersTable).where(whereClause).orderBy(desc(customersTable.createdAt)).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)` }).from(customersTable).where(whereClause),
  ]);

  const customerIds = data.map((customer) => customer.id);
  const [vehicleCounts, invoiceTotals] = customerIds.length === 0
    ? [[], []]
    : await Promise.all([
        db.select({
          customerId: vehiclesTable.customerId,
          count: sql<number>`count(*)`,
        })
          .from(vehiclesTable)
          .where(inArray(vehiclesTable.customerId, customerIds))
          .groupBy(vehiclesTable.customerId),
        db.select({
          customerId: repairOrdersTable.customerId,
          totalBilled: sql<number>`coalesce(sum(${invoicesTable.total}), 0)`,
          totalPaid: sql<number>`coalesce(sum(${invoicesTable.amountPaid}), 0)`,
        })
          .from(invoicesTable)
          .innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId))
          .where(inArray(repairOrdersTable.customerId, customerIds))
          .groupBy(repairOrdersTable.customerId),
      ]);
  const vehicleCountByCustomer = new Map(vehicleCounts.map((row) => [row.customerId, Number(row.count)]));
  const invoiceTotalsByCustomer = new Map(invoiceTotals.map((row) => [
    row.customerId,
    { totalBilled: Number(row.totalBilled), totalPaid: Number(row.totalPaid) },
  ]));
  const enriched = data.map((customer) => {
    const totals = invoiceTotalsByCustomer.get(customer.id);
    return {
      ...customer,
      vehicleCount: vehicleCountByCustomer.get(customer.id) ?? 0,
      totalBilled: totals?.totalBilled ?? 0,
      totalPaid: totals?.totalPaid ?? 0,
    };
  });

  res.json({ data: enriched, total: Number(countResult[0].count), page, limit });
});

router.post("/", requirePermission("customers", "create"), async (req, res) => {
  const {
    firstName, lastName, email, phone, address, city, state, zip, notes, categoryId,
    preferredChannel, smsOptOut, taxExempt, taxExemptNumber, timeZone,
    smsMarketingConsent, smsMarketingConsentSource,
    emailMarketingConsent, emailMarketingConsentSource,
  } = req.body;
  const consentError = validateConsentInput({
    smsMarketingConsent, smsMarketingConsentSource,
    emailMarketingConsent, emailMarketingConsentSource,
    timeZone,
  });
  if (consentError) return res.status(400).json({ error: consentError });
  if (smsOptOut === "true" && smsMarketingConsent === true) {
    return res.status(400).json({ error: "A customer cannot be opted out of SMS and opted in to SMS marketing at the same time" });
  }
  const consentedAt = new Date();
  const [customer] = await db.insert(customersTable).values({
    firstName, lastName, email, phone, address, city, state, zip, notes,
    categoryId: categoryId || null,
    taxExempt: taxExempt === true || taxExempt === "true",
    taxExemptNumber: taxExemptNumber || null,
    ...(preferredChannel && ["email", "sms", "both"].includes(preferredChannel) ? { preferredChannel } : {}),
    ...(smsOptOut === "true" || smsOptOut === "false" ? { smsOptOut } : {}),
    timeZone: typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : null,
    smsMarketingConsent: smsOptOut === "true" ? false : smsMarketingConsent === true,
    smsMarketingConsentAt: smsOptOut === "true" ? null : smsMarketingConsent === true ? consentedAt : null,
    smsMarketingConsentSource: smsOptOut === "true" ? null : smsMarketingConsent === true ? smsMarketingConsentSource.trim() : null,
    smsMarketingOptOutAt: smsOptOut === "true" ? consentedAt : null,
    smsMarketingOptOutSource: smsOptOut === "true" ? "Staff recorded SMS opt-out" : null,
    emailMarketingConsent: emailMarketingConsent === true,
    emailMarketingConsentAt: emailMarketingConsent === true ? consentedAt : null,
    emailMarketingConsentSource: emailMarketingConsent === true ? emailMarketingConsentSource.trim() : null,
  }).returning();
  res.status(201).json({ ...customer, vehicleCount: 0, totalBilled: 0, totalPaid: 0 });
});

router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  const [customer] = await db.select().from(customersTable).where(eq(customersTable.id, id));
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const [vehicleCount] = await db.select({ count: sql<number>`count(*)` }).from(vehiclesTable).where(eq(vehiclesTable.customerId, id));
  const invoices = await db.select({ total: invoicesTable.total, amountPaid: invoicesTable.amountPaid }).from(invoicesTable).innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId)).where(eq(repairOrdersTable.customerId, id));
  const totalBilled = invoices.reduce((sum, inv) => sum + Number(inv.total), 0);
  const totalPaid = invoices.reduce((sum, inv) => sum + Number(inv.amountPaid), 0);
  res.json({ ...customer, vehicleCount: Number(vehicleCount.count), totalBilled, totalPaid });
});

router.put("/:id", requirePermission("customers", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const {
    firstName, lastName, email, phone, address, city, state, zip, notes, categoryId,
    preferredChannel, smsOptOut, taxExempt, taxExemptNumber, timeZone,
    smsMarketingConsent, smsMarketingConsentSource,
    emailMarketingConsent, emailMarketingConsentSource,
  } = req.body;
  const consentError = validateConsentInput({
    smsMarketingConsent, smsMarketingConsentSource,
    emailMarketingConsent, emailMarketingConsentSource,
    timeZone,
  });
  if (consentError) return res.status(400).json({ error: consentError });
  const [currentCustomer] = await db.select({
    id: customersTable.id,
    smsMarketingConsent: customersTable.smsMarketingConsent,
    smsMarketingConsentAt: customersTable.smsMarketingConsentAt,
    smsOptOut: customersTable.smsOptOut,
    smsMarketingOptOutAt: customersTable.smsMarketingOptOutAt,
    smsMarketingOptOutSource: customersTable.smsMarketingOptOutSource,
    emailMarketingConsent: customersTable.emailMarketingConsent,
    emailMarketingConsentAt: customersTable.emailMarketingConsentAt,
  }).from(customersTable).where(eq(customersTable.id, id));
  if (!currentCustomer) return res.status(404).json({ error: "Customer not found" });
  if (
    currentCustomer.smsOptOut === "true" &&
    (smsOptOut === "false" || smsMarketingConsent === true)
  ) {
    return res.status(409).json({ error: "The customer must reply START before SMS consent can be restored" });
  }
  if (smsOptOut === "true" && smsMarketingConsent === true) {
    return res.status(400).json({ error: "A customer cannot be opted out of SMS and opted in to SMS marketing at the same time" });
  }
  const consentedAt = new Date();
  const [customer] = await db.update(customersTable).set({
    firstName, lastName, email, phone, address, city, state, zip, notes,
    categoryId: categoryId || null,
    taxExempt: taxExempt === true || taxExempt === "true",
    taxExemptNumber: taxExemptNumber || null,
    ...(preferredChannel && ["email", "sms", "both"].includes(preferredChannel) ? { preferredChannel } : {}),
    ...(smsOptOut === "true" ? {
      smsOptOut: "true",
      smsMarketingConsent: false,
      smsMarketingConsentAt: null,
      smsMarketingConsentSource: null,
      smsMarketingOptOutAt: currentCustomer.smsMarketingOptOutAt ?? consentedAt,
      smsMarketingOptOutSource: currentCustomer.smsMarketingOptOutSource ?? "Staff recorded SMS opt-out",
    } : smsOptOut === "false" ? { smsOptOut: "false" } : {}),
    ...(typeof timeZone === "string" || timeZone === null
      ? { timeZone: typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : null }
      : {}),
    ...(typeof smsMarketingConsent === "boolean" ? {
      smsMarketingConsent,
      smsMarketingConsentAt: smsMarketingConsent
        ? currentCustomer.smsMarketingConsent ? currentCustomer.smsMarketingConsentAt ?? consentedAt : consentedAt
        : null,
      smsMarketingConsentSource: smsMarketingConsent ? smsMarketingConsentSource.trim() : null,
      ...(smsMarketingConsent ? { smsMarketingOptOutAt: null, smsMarketingOptOutSource: null } : {}),
    } : {}),
    ...(typeof emailMarketingConsent === "boolean" ? {
      emailMarketingConsent,
      emailMarketingConsentAt: emailMarketingConsent
        ? currentCustomer.emailMarketingConsent ? currentCustomer.emailMarketingConsentAt ?? consentedAt : consentedAt
        : null,
      emailMarketingConsentSource: emailMarketingConsent ? emailMarketingConsentSource.trim() : null,
      ...(emailMarketingConsent ? { emailMarketingOptOut: false, emailMarketingOptOutAt: null } : {}),
    } : {}),
    updatedAt: new Date(),
  }).where(eq(customersTable.id, id)).returning();
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const [vehicleCount] = await db.select({ count: sql<number>`count(*)` }).from(vehiclesTable).where(eq(vehiclesTable.customerId, id));
  const invoices = await db.select({ total: invoicesTable.total, amountPaid: invoicesTable.amountPaid }).from(invoicesTable).innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId)).where(eq(repairOrdersTable.customerId, id));
  const totalBilled = invoices.reduce((sum, inv) => sum + Number(inv.total), 0);
  const totalPaid = invoices.reduce((sum, inv) => sum + Number(inv.amountPaid), 0);
  res.json({ ...customer, vehicleCount: Number(vehicleCount.count), totalBilled, totalPaid });
});

router.delete("/:id", requirePermission("customers", "delete"), async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(customersTable).where(eq(customersTable.id, id));
  res.status(204).send();
});

router.get("/:id/vehicles", async (req, res) => {
  const id = Number(req.params.id);
  const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.customerId, id)).orderBy(desc(vehiclesTable.createdAt));
  res.json(vehicles);
});

router.get("/:id/statement", async (req, res) => {
  const id = Number(req.params.id);
  const [customer] = await db.select().from(customersTable).where(eq(customersTable.id, id));
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const invoices = await db.select({ invoice: invoicesTable }).from(invoicesTable).innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId)).where(eq(repairOrdersTable.customerId, id)).orderBy(desc(invoicesTable.createdAt));
  const statementInvoices = invoices.map(({ invoice }) => invoice);
  const totalBilled = statementInvoices.reduce((sum, inv) => sum + Number(inv.total), 0);
  const totalPaid = statementInvoices.reduce((sum, inv) => sum + Number(inv.amountPaid), 0);
  const balance = totalBilled - totalPaid;
  const [vehicleCount] = await db.select({ count: sql<number>`count(*)` }).from(vehiclesTable).where(eq(vehiclesTable.customerId, id));
  const discountHistory = await db.select({
    discountCode: invoiceItemsTable.discountCode,
    discountDate: sql<Date>`coalesce(${invoicesTable.issuedAt}, ${invoicesTable.createdAt})`,
    invoiceId: invoicesTable.id,
    invoiceNumber: invoicesTable.invoiceNumber,
    repairOrderId: repairOrdersTable.id,
    repairOrderNumber: repairOrdersTable.orderNumber,
  })
    .from(invoiceItemsTable)
    .innerJoin(invoicesTable, eq(invoicesTable.id, invoiceItemsTable.invoiceId))
    .innerJoin(repairOrdersTable, eq(repairOrdersTable.id, invoicesTable.repairOrderId))
    .where(and(
      eq(repairOrdersTable.customerId, id),
      ne(invoicesTable.status, "void"),
      isNotNull(invoiceItemsTable.discountCode),
      sql`btrim(${invoiceItemsTable.discountCode}) <> ''`,
    ))
    .orderBy(desc(sql`coalesce(${invoicesTable.issuedAt}, ${invoicesTable.createdAt})`), desc(invoicesTable.id), invoiceItemsTable.position);
  res.json({
    customer: { ...customer, vehicleCount: Number(vehicleCount.count), totalBilled, totalPaid },
    invoices: statementInvoices,
    totalBilled,
    totalPaid,
    balance,
    discountHistory,
  });
});

export default router;

function validateConsentInput(input: {
  smsMarketingConsent?: unknown;
  smsMarketingConsentSource?: unknown;
  emailMarketingConsent?: unknown;
  emailMarketingConsentSource?: unknown;
  timeZone?: unknown;
}): string | null {
  if (input.smsMarketingConsent !== undefined && typeof input.smsMarketingConsent !== "boolean") {
    return "SMS marketing consent must be true or false";
  }
  if (input.emailMarketingConsent !== undefined && typeof input.emailMarketingConsent !== "boolean") {
    return "Email marketing consent must be true or false";
  }
  if (input.smsMarketingConsent === true &&
      (typeof input.smsMarketingConsentSource !== "string" || !input.smsMarketingConsentSource.trim())) {
    return "Record how SMS marketing consent was received";
  }
  if (input.emailMarketingConsent === true &&
      (typeof input.emailMarketingConsentSource !== "string" || !input.emailMarketingConsentSource.trim())) {
    return "Record how email marketing consent was received";
  }
  if (typeof input.smsMarketingConsentSource === "string" && input.smsMarketingConsentSource.length > 200) {
    return "SMS consent source must be 200 characters or fewer";
  }
  if (typeof input.emailMarketingConsentSource === "string" && input.emailMarketingConsentSource.length > 200) {
    return "Email consent source must be 200 characters or fewer";
  }
  if (input.timeZone !== undefined && input.timeZone !== null && input.timeZone !== "" &&
      (typeof input.timeZone !== "string" || !isValidTimeZone(input.timeZone))) {
    return "Use a valid IANA time zone, such as America/New_York";
  }
  return null;
}
