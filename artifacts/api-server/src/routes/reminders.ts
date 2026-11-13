import { Router } from "express";
import { db } from "@workspace/db";
import { remindersTable, customersTable, vehiclesTable, repairOrdersTable } from "@workspace/db";
import { eq, sql, desc, and, lte } from "drizzle-orm";
import { sendTemplatedEmail } from "../lib/email.js";
import { requirePermission } from "../lib/auth.js";
import { reminderInputSchema, nextReminderState } from "../lib/service-reminder-input.js";

const router: Router = Router();
router.use(requirePermission("reminders", "view"));

async function sendReminderEmail(reminder: any, req: any): Promise<{ ok: boolean; error?: string }> {
  try {
    const customer = reminder.customer;
    if (!customer?.email) return { ok: false, error: "No customer email" };
    const vehicle = reminder.vehicle;
    const vehicleInfo = vehicle
      ? [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") +
        (vehicle.licensePlate ? ` (${vehicle.licensePlate})` : "")
      : "your vehicle";
    const result = await sendTemplatedEmail("service_reminder", customer.email, {
      customerName: `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || "Customer",
      customerEmail: customer.email,
      shopName: process.env.SHOP_NAME || "Our Shop",
      serviceType: reminder.serviceType,
      dueDate: reminder.dueDate,
      dueMileage: reminder.dueMileage ? String(reminder.dueMileage) : "—",
      vehicleInfo,
    });
    if (!result.ok) req.log?.warn({ err: result.error, id: reminder.id }, "Reminder email failed");
    return result;
  } catch (err: any) {
    const message = err?.message || "Reminder email threw";
    req.log?.error({ err, id: reminder?.id }, "sendReminderEmail crashed");
    return { ok: false, error: message };
  }
}

async function enrichReminder(reminder: any) {
  const [customer, vehicle] = await Promise.all([
    db.select().from(customersTable).where(eq(customersTable.id, reminder.customerId)).then(r => r[0]),
    reminder.vehicleId ? db.select().from(vehiclesTable).where(eq(vehiclesTable.id, reminder.vehicleId)).then(r => r[0]) : Promise.resolve(null),
  ]);
  return { ...reminder, customer, vehicle };
}

router.get("/", async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const limit = Number(req.query.limit ?? 20);
  const repairOrderId = req.query.repairOrderId === undefined ? undefined : Number(req.query.repairOrderId);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 500 ||
      (repairOrderId !== undefined && (!Number.isInteger(repairOrderId) || repairOrderId < 1))) {
    res.status(400).json({ error: "Invalid reminder filters" }); return;
  }
  const sent = req.query.sent !== undefined ? req.query.sent === "true" : undefined;
  const overdue = req.query.overdue === "true";
  const offset = (page - 1) * limit;

  const conditions = [];
  if (sent !== undefined) conditions.push(eq(remindersTable.sent, sent));
  if (repairOrderId !== undefined) conditions.push(eq(remindersTable.repairOrderId, repairOrderId));
  if (overdue) conditions.push(lte(remindersTable.dueDate, new Date(Date.now() - 86400000).toISOString().slice(0, 10)), eq(remindersTable.sent, false));
  const where = and(...conditions);
  const reminders = await db.select().from(remindersTable).where(where).orderBy(remindersTable.dueDate).limit(limit).offset(offset);
  const [countResult] = await db.select({ count: sql<number>`count(*)` }).from(remindersTable).where(where);
  const enriched = await Promise.all(reminders.map(enrichReminder));
  res.json({ data: enriched, total: Number(countResult.count), page, limit });
});

async function validateRepairOrderLink(input: {
  repairOrderId?: number | null; customerId: number; vehicleId?: number | null; serviceType: string; dueMileage?: number | null;
}) {
  if (!input.repairOrderId) return null;
  const [order] = await db.select().from(repairOrdersTable).where(eq(repairOrdersTable.id, input.repairOrderId));
  if (!order || order.customerId !== input.customerId || order.vehicleId !== input.vehicleId) {
    return "Repair order must match the selected customer and vehicle";
  }
  if (order.status === "cancelled") return "Cannot record an oil change on a cancelled repair order";
  if (input.serviceType !== "Oil Change" || input.dueMileage == null) return "Oil-change reminders require a due date and mileage";
  const mileage = order.mileageOut ?? order.mileageIn;
  if (mileage != null && input.dueMileage <= mileage) return "Next oil-change mileage must be greater than the service mileage";
  return null;
}

router.post("/", requirePermission("reminders", "create"), async (req, res) => {
  const parsed = reminderInputSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter valid reminder details, due date, and whole-number mileage" }); return; }
  const input = parsed.data;
  const error = await validateRepairOrderLink(input);
  if (error) { res.status(400).json({ error }); return; }
  const [reminder] = await db.insert(remindersTable).values({
    ...input, sent: false, labelPrinted: false,
  }).onConflictDoNothing({ target: remindersTable.repairOrderId }).returning();
  if (!reminder) { res.status(409).json({ error: "This repair order already has an oil-change reminder. Reload to edit it." }); return; }
  res.status(201).json(await enrichReminder(reminder));
});

router.get("/:id", async (req, res) => {
  const [reminder] = await db.select().from(remindersTable).where(eq(remindersTable.id, Number(req.params.id)));
  if (!reminder) return res.status(404).json({ error: "Reminder not found" });
  res.json(await enrichReminder(reminder));
});

router.put("/:id", requirePermission("reminders", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = reminderInputSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter valid reminder details, due date, and whole-number mileage" }); return; }
  const [current] = await db.select().from(remindersTable).where(eq(remindersTable.id, id));
  if (!current) { res.status(404).json({ error: "Reminder not found" }); return; }
  if (parsed.data.repairOrderId !== undefined && parsed.data.repairOrderId !== current.repairOrderId) {
    res.status(400).json({ error: "A reminder's repair order cannot be changed" }); return;
  }
  const input = { ...parsed.data, repairOrderId: current.repairOrderId };
  const error = await validateRepairOrderLink(input);
  if (error) { res.status(400).json({ error }); return; }
  const [reminder] = await db.update(remindersTable).set({
    ...input,
    dueMileage: input.dueMileage ?? null,
    ...nextReminderState(current, input),
    updatedAt: new Date(),
  }).where(eq(remindersTable.id, id)).returning();
  if (!reminder) return res.status(404).json({ error: "Reminder not found" });
  res.json(await enrichReminder(reminder));
});

router.delete("/:id", requirePermission("reminders", "delete"), async (req, res) => {
  await db.delete(remindersTable).where(eq(remindersTable.id, Number(req.params.id)));
  res.status(204).send();
});

// Manually send a single reminder email
router.post("/:id/send", requirePermission("reminders", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const [reminder] = await db.select().from(remindersTable).where(eq(remindersTable.id, id));
  if (!reminder) return res.status(404).json({ error: "Reminder not found" });
  const enriched = await enrichReminder(reminder);
  const result = await sendReminderEmail(enriched, req);
  if (result.ok) {
    await db.update(remindersTable).set({ sent: true, sentAt: new Date(), updatedAt: new Date() }).where(eq(remindersTable.id, id));
  }
  res.json({ sent: result.ok, error: result.error, reminder: await enrichReminder((await db.select().from(remindersTable).where(eq(remindersTable.id, id)))[0]) });
});

// Cron-style endpoint: send all due, unsent reminders
router.post("/send-due", requirePermission("reminders", "edit"), async (req, res) => {
  const today = new Date().toISOString().split("T")[0];
  const due = await db.select().from(remindersTable).where(and(eq(remindersTable.sent, false), lte(remindersTable.dueDate, today)));
  const results: Array<{ id: number; sent: boolean; error?: string }> = [];
  for (const reminder of due) {
    const enriched = await enrichReminder(reminder);
    const result = await sendReminderEmail(enriched, req);
    if (result.ok) {
      await db.update(remindersTable).set({ sent: true, sentAt: new Date(), updatedAt: new Date() }).where(eq(remindersTable.id, reminder.id));
    }
    results.push({ id: reminder.id, sent: result.ok, error: result.error });
  }
  res.json({ processed: results.length, sent: results.filter(r => r.sent).length, results });
});

export default router;
