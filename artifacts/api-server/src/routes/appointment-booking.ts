import { Router } from "express";
import {
  appointmentBookingHoldsTable,
  appointmentBookingServicesTable,
  appointmentBookingSettingsTable,
  appointmentResourcesTable,
  db,
} from "@workspace/db";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getUser, requirePermission, requireRole } from "../lib/auth.js";
import { readBookingSettings } from "../lib/booking-availability.js";
import { isValidHolidayList, isValidTimeZone, validateWorkingHours } from "../lib/booking-time.js";

const router: Router = Router();
const managerOnly = requireRole("admin", "manager");

function responseSettings(row: Awaited<ReturnType<typeof readBookingSettings>>) {
  return {
    enabled: row.enabled,
    timeZone: row.timeZone,
    workingHours: row.workingHours,
    holidays: row.holidays,
    minimumLeadMinutes: row.minimumLeadMinutes,
    maximumDaysAhead: row.maximumDaysAhead,
    slotIntervalMinutes: row.slotIntervalMinutes,
    holdMinutes: row.holdMinutes,
    confirmationPolicy: row.confirmationPolicy,
    defaultResourceId: row.defaultResourceId,
  };
}

router.get("/booking/settings", requirePermission("appointments", "view"), async (_req, res): Promise<void> => {
  res.json(responseSettings(await readBookingSettings()));
});

router.put("/booking/settings", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const body = req.body ?? {};
  const minimumLeadMinutes = Number(body.minimumLeadMinutes);
  const maximumDaysAhead = Number(body.maximumDaysAhead);
  const slotIntervalMinutes = Number(body.slotIntervalMinutes);
  const holdMinutes = Number(body.holdMinutes);
  const defaultResourceId = body.defaultResourceId == null || body.defaultResourceId === ""
    ? null
    : Number(body.defaultResourceId);

  if (typeof body.enabled !== "boolean" ||
      !isValidTimeZone(body.timeZone) ||
      !validateWorkingHours(body.workingHours) ||
      !isValidHolidayList(body.holidays) ||
      !Number.isSafeInteger(minimumLeadMinutes) || minimumLeadMinutes < 0 || minimumLeadMinutes > 10080 ||
      !Number.isSafeInteger(maximumDaysAhead) || maximumDaysAhead < 1 || maximumDaysAhead > 180 ||
      ![15, 30, 60].includes(slotIntervalMinutes) ||
      !Number.isSafeInteger(holdMinutes) || holdMinutes < 1 || holdMinutes > 30 ||
      !["request", "confirm"].includes(body.confirmationPolicy) ||
      (defaultResourceId !== null && (!Number.isSafeInteger(defaultResourceId) || defaultResourceId <= 0))) {
    res.status(400).json({ error: "Review the time zone, business hours, holidays, lead time, slot interval, hold time, and confirmation policy." });
    return;
  }

  const [defaultResource] = defaultResourceId === null
    ? []
    : await db.select().from(appointmentResourcesTable).where(and(
      eq(appointmentResourcesTable.id, defaultResourceId),
      eq(appointmentResourcesTable.active, true),
    ));
  if (defaultResourceId !== null && !defaultResource) {
    res.status(400).json({ error: "Select an active default resource." });
    return;
  }

  if (body.enabled) {
    const [publicService] = await db.select({ id: appointmentBookingServicesTable.id })
      .from(appointmentBookingServicesTable)
      .innerJoin(appointmentResourcesTable, eq(appointmentBookingServicesTable.resourceId, appointmentResourcesTable.id))
      .where(and(
        eq(appointmentBookingServicesTable.active, true),
        eq(appointmentBookingServicesTable.isPublic, true),
        eq(appointmentResourcesTable.active, true),
      ))
      .limit(1);
    if (!defaultResource || !publicService) {
      res.status(400).json({ error: "Add an active default resource and at least one public service before enabling online booking." });
      return;
    }
    if (!Object.values(body.workingHours as Record<string, unknown[]>).some((windows) => windows.length > 0)) {
      res.status(400).json({ error: "Add at least one opening-hours window before enabling online booking." });
      return;
    }
  }

  const user = getUser(req);
  const [saved] = await db.insert(appointmentBookingSettingsTable).values({
    id: 1,
    enabled: body.enabled,
    timeZone: body.timeZone,
    workingHours: body.workingHours,
    holidays: body.holidays,
    minimumLeadMinutes,
    maximumDaysAhead,
    slotIntervalMinutes,
    holdMinutes,
    confirmationPolicy: body.confirmationPolicy,
    defaultResourceId,
    updatedById: user?.id ?? null,
    updatedAt: new Date(),
  }).onConflictDoUpdate({
    target: appointmentBookingSettingsTable.id,
    set: {
      enabled: body.enabled,
      timeZone: body.timeZone,
      workingHours: body.workingHours,
      holidays: body.holidays,
      minimumLeadMinutes,
      maximumDaysAhead,
      slotIntervalMinutes,
      holdMinutes,
      confirmationPolicy: body.confirmationPolicy,
      defaultResourceId,
      updatedById: user?.id ?? null,
      updatedAt: new Date(),
    },
  }).returning();
  res.json(responseSettings(saved));
});

router.get("/booking/resources", requirePermission("appointments", "view"), async (_req, res): Promise<void> => {
  const resources = await db.select().from(appointmentResourcesTable).orderBy(asc(appointmentResourcesTable.name));
  res.json(resources);
});

router.post("/booking/resources", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const capacity = Number(req.body?.capacity);
  const active = req.body?.active;
  if (!name || name.length > 100 || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 50 ||
      typeof active !== "boolean") {
    res.status(400).json({ error: "Enter a resource name, capacity from 1 to 50, and active status." });
    return;
  }
  const [duplicate] = await db.select({ id: appointmentResourcesTable.id })
    .from(appointmentResourcesTable)
    .where(sql`lower(${appointmentResourcesTable.name}) = lower(${name})`)
    .limit(1);
  if (duplicate) {
    res.status(409).json({ error: "A resource with that name already exists." });
    return;
  }
  const [resource] = await db.insert(appointmentResourcesTable).values({
    name,
    capacity,
    active,
    updatedAt: new Date(),
  }).returning();
  const settings = await readBookingSettings();
  if (active && settings.defaultResourceId == null) {
    await db.insert(appointmentBookingSettingsTable).values({ id: 1, defaultResourceId: resource.id })
      .onConflictDoUpdate({ target: appointmentBookingSettingsTable.id, set: { defaultResourceId: resource.id, updatedAt: new Date() } });
  }
  res.status(201).json(resource);
});

router.put("/booking/resources/:id", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const capacity = Number(req.body?.capacity);
  const active = req.body?.active;
  if (!Number.isSafeInteger(id) || id <= 0 || !name || name.length > 100 ||
      !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 50 || typeof active !== "boolean") {
    res.status(400).json({ error: "Enter a resource name, capacity from 1 to 50, and active status." });
    return;
  }
  const [duplicate] = await db.select({ id: appointmentResourcesTable.id })
    .from(appointmentResourcesTable)
    .where(and(sql`lower(${appointmentResourcesTable.name}) = lower(${name})`, ne(appointmentResourcesTable.id, id)))
    .limit(1);
  if (duplicate) {
    res.status(409).json({ error: "A resource with that name already exists." });
    return;
  }
  const [resource] = await db.update(appointmentResourcesTable)
    .set({ name, capacity, active, updatedAt: new Date() })
    .where(eq(appointmentResourcesTable.id, id))
    .returning();
  if (!resource) {
    res.status(404).json({ error: "Resource not found." });
    return;
  }
  if (!active) {
    await db.update(appointmentBookingServicesTable).set({ active: false, updatedAt: new Date() })
      .where(eq(appointmentBookingServicesTable.resourceId, id));
    await db.delete(appointmentBookingHoldsTable).where(eq(appointmentBookingHoldsTable.resourceId, id));
    await db.update(appointmentBookingSettingsTable).set({ enabled: false, defaultResourceId: null, updatedAt: new Date() })
      .where(eq(appointmentBookingSettingsTable.defaultResourceId, id));
  }
  res.json(resource);
});

router.delete("/booking/resources/:id", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid resource id." });
    return;
  }
  await db.update(appointmentResourcesTable).set({ active: false, updatedAt: new Date() })
    .where(eq(appointmentResourcesTable.id, id));
  await db.update(appointmentBookingServicesTable).set({ active: false, updatedAt: new Date() })
    .where(eq(appointmentBookingServicesTable.resourceId, id));
  await db.delete(appointmentBookingHoldsTable).where(eq(appointmentBookingHoldsTable.resourceId, id));
  await db.update(appointmentBookingSettingsTable).set({ enabled: false, defaultResourceId: null, updatedAt: new Date() })
    .where(eq(appointmentBookingSettingsTable.defaultResourceId, id));
  res.status(204).send();
});

router.get("/booking/services", requirePermission("appointments", "view"), async (_req, res): Promise<void> => {
  const services = await db.select({
    id: appointmentBookingServicesTable.id,
    resourceId: appointmentBookingServicesTable.resourceId,
    name: appointmentBookingServicesTable.name,
    description: appointmentBookingServicesTable.description,
    durationMinutes: appointmentBookingServicesTable.durationMinutes,
    isPublic: appointmentBookingServicesTable.isPublic,
    active: appointmentBookingServicesTable.active,
    sortOrder: appointmentBookingServicesTable.sortOrder,
    resourceName: appointmentResourcesTable.name,
  }).from(appointmentBookingServicesTable)
    .innerJoin(appointmentResourcesTable, eq(appointmentBookingServicesTable.resourceId, appointmentResourcesTable.id))
    .orderBy(asc(appointmentBookingServicesTable.sortOrder), asc(appointmentBookingServicesTable.name));
  res.json(services);
});

async function validateServiceInput(body: any) {
  const resourceId = Number(body?.resourceId);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const durationMinutes = Number(body?.durationMinutes);
  const sortOrder = Number(body?.sortOrder);
  if (!Number.isSafeInteger(resourceId) || resourceId <= 0 || !name || name.length > 100 ||
      (body.description != null && (typeof body.description !== "string" || body.description.length > 1000)) ||
      !Number.isSafeInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440 ||
      typeof body.isPublic !== "boolean" || typeof body.active !== "boolean" ||
      !Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) {
    return { error: "Enter a service name, active resource, duration from 5 to 1440 minutes, visibility, and status." } as const;
  }
  const [resource] = await db.select().from(appointmentResourcesTable)
    .where(and(eq(appointmentResourcesTable.id, resourceId), eq(appointmentResourcesTable.active, true)));
  if (!resource) return { error: "Select an active resource." } as const;
  return {
    value: {
      resourceId,
      name,
      description: typeof body.description === "string" ? body.description.trim() || null : null,
      durationMinutes,
      isPublic: body.isPublic,
      active: body.active,
      sortOrder,
      updatedAt: new Date(),
    },
  } as const;
}

router.post("/booking/services", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const parsed = await validateServiceInput(req.body);
  if ("error" in parsed) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const [service] = await db.insert(appointmentBookingServicesTable).values(parsed.value).returning();
  res.status(201).json({
    ...service,
    resourceName: (await db.select({ name: appointmentResourcesTable.name }).from(appointmentResourcesTable)
      .where(eq(appointmentResourcesTable.id, service.resourceId)))[0]?.name ?? "",
  });
});

router.put("/booking/services/:id", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid service id." });
    return;
  }
  const parsed = await validateServiceInput(req.body);
  if ("error" in parsed) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const [service] = await db.update(appointmentBookingServicesTable).set(parsed.value)
    .where(eq(appointmentBookingServicesTable.id, id)).returning();
  if (!service) {
    res.status(404).json({ error: "Service not found." });
    return;
  }
  if (!service.active) await db.delete(appointmentBookingHoldsTable).where(eq(appointmentBookingHoldsTable.serviceId, id));
  const [resource] = await db.select({ name: appointmentResourcesTable.name }).from(appointmentResourcesTable)
    .where(eq(appointmentResourcesTable.id, service.resourceId));
  res.json({ ...service, resourceName: resource?.name ?? "" });
});

router.delete("/booking/services/:id", managerOnly, requirePermission("appointments", "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid service id." });
    return;
  }
  await db.update(appointmentBookingServicesTable).set({ active: false, updatedAt: new Date() })
    .where(eq(appointmentBookingServicesTable.id, id));
  await db.delete(appointmentBookingHoldsTable).where(eq(appointmentBookingHoldsTable.serviceId, id));
  res.status(204).send();
});

export default router;
