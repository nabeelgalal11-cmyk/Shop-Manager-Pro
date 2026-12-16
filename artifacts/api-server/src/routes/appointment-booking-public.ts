import { Router, type Request, type Response } from "express";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  appointmentBookingHoldsTable,
  appointmentBookingRateLimitsTable,
  appointmentBookingServicesTable,
  appointmentBookingSettingsTable,
  appointmentResourcesTable,
  appointmentsTable,
  customersTable,
  db,
  shopSettingsTable,
  vehiclesTable,
} from "@workspace/db";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { escapeHtml, sendTemplatedEmail } from "../lib/email.js";
import { attemptAppointmentEmail } from "../lib/appointment-email.js";
import { AppointmentCapacityError, lockAndAssertAppointmentCapacity } from "../lib/appointment-capacity.js";
import {
  BookingRequestError,
  DEFAULT_BOOKING_SETTINGS,
  listAvailableBookingSlots,
  readBookingService,
  readBookingSettings,
} from "../lib/booking-availability.js";
import { isSlotWithinPolicy, localPartsForInstant } from "../lib/booking-time.js";

const router: Router = Router();
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ACTIVE_STATUSES = new Set(["pending", "scheduled", "confirmed", "in_progress"]);

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function validateToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

async function allowRequest(req: Request, scope: string, limit: number, windowMinutes: number): Promise<boolean> {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const secret = process.env.SESSION_SECRET || "dev-only-insecure-secret";
  const ipHash = createHmac("sha256", secret).update(ip).digest("hex");
  const now = new Date();
  const expiredBefore = new Date(now.getTime() - windowMinutes * 60_000);

  await db.delete(appointmentBookingRateLimitsTable).where(
    lt(appointmentBookingRateLimitsTable.windowStartedAt, new Date(now.getTime() - 24 * 60 * 60_000)),
  );

  const [row] = await db.insert(appointmentBookingRateLimitsTable).values({
    ipHash,
    scope,
    windowStartedAt: now,
    requestCount: 1,
  }).onConflictDoUpdate({
    target: [appointmentBookingRateLimitsTable.ipHash, appointmentBookingRateLimitsTable.scope],
    set: {
      requestCount: sql`CASE WHEN ${appointmentBookingRateLimitsTable.windowStartedAt} < ${expiredBefore}
        THEN 1 ELSE ${appointmentBookingRateLimitsTable.requestCount} + 1 END`,
      windowStartedAt: sql`CASE WHEN ${appointmentBookingRateLimitsTable.windowStartedAt} < ${expiredBefore}
        THEN ${now} ELSE ${appointmentBookingRateLimitsTable.windowStartedAt} END`,
    },
  }).returning({ requestCount: appointmentBookingRateLimitsTable.requestCount });
  return Number(row?.requestCount ?? limit + 1) <= limit;
}

function tooManyRequests(res: Response): void {
  res.status(429).json({ error: "Too many booking requests. Please wait a few minutes and try again." });
}

function publicOrigin(req: Request): string {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  if (configured) {
    const url = new URL(configured);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("PUBLIC_BASE_URL must be a safe HTTP(S) URL");
    }
    return url.origin;
  }
  const host = req.get("host") || "";
  if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) throw new Error("Could not determine the booking URL");
  return new URL(`${req.protocol}://${host}`).origin;
}

function managementUrl(req: Request, token: string): string {
  return new URL(`/book/manage/${encodeURIComponent(token)}`, publicOrigin(req)).toString();
}

function timeZoneDateTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "full",
    timeStyle: "short",
  }).format(instant);
}

function toEmailVars(input: {
  customerName: string;
  shopName: string;
  serviceType: string;
  scheduledAt: Date;
  timeZone: string;
  manageUrl: string;
  status: "pending" | "confirmed";
}): Record<string, string> {
  return {
    customerName: escapeHtml(input.customerName),
    shopName: escapeHtml(input.shopName),
    serviceType: escapeHtml(input.serviceType),
    appointmentDateTime: escapeHtml(timeZoneDateTime(input.scheduledAt, input.timeZone)),
    bookingStatus: escapeHtml(input.status === "pending" ? "Request received — waiting for shop confirmation" : "Confirmed"),
    manageUrl: escapeHtml(input.manageUrl),
  };
}

async function loadManageableAppointment(token: string) {
  if (!validateToken(token)) return null;
  const [appointment] = await db.select({
    id: appointmentsTable.id,
    status: appointmentsTable.status,
    scheduledAt: appointmentsTable.scheduledAt,
    estimatedDuration: appointmentsTable.estimatedDuration,
    serviceType: appointmentsTable.serviceType,
    bookingServiceId: appointmentsTable.bookingServiceId,
    bookingResourceId: appointmentsTable.bookingResourceId,
    customerId: appointmentsTable.customerId,
  }).from(appointmentsTable).where(and(
    eq(appointmentsTable.bookingManageTokenHash, hashToken(token)),
    gt(appointmentsTable.bookingManageTokenExpiresAt, new Date()),
  ));
  return appointment ?? null;
}

function publicAppointmentSummary(
  appointment: {
    status: string;
    scheduledAt: Date;
    estimatedDuration: number | null;
    serviceType: string;
    bookingServiceId?: number | null;
  },
  timeZone: string,
  message?: string | null,
  serviceCanBeRescheduled = true,
) {
  const future = appointment.scheduledAt.getTime() > Date.now();
  const active = ACTIVE_STATUSES.has(appointment.status);
  return {
    serviceType: appointment.serviceType,
    serviceId: appointment.bookingServiceId ?? null,
    status: appointment.status,
    scheduledAt: appointment.scheduledAt.toISOString(),
    estimatedDuration: appointment.estimatedDuration ?? 60,
    timeZone,
    canCancel: active && future,
    canReschedule: active && future && !!appointment.bookingServiceId && serviceCanBeRescheduled,
    ...(message ? { message } : {}),
  };
}

router.get("/config", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "config", 120, 5))) {
    tooManyRequests(res);
    return;
  }
  const [settings, shop] = await Promise.all([
    readBookingSettings(),
    db.select().from(shopSettingsTable).limit(1).then((rows) => rows[0] ?? null),
  ]);
  const services = settings.enabled
    ? await db.select({
        id: appointmentBookingServicesTable.id,
        name: appointmentBookingServicesTable.name,
        description: appointmentBookingServicesTable.description,
        durationMinutes: appointmentBookingServicesTable.durationMinutes,
      }).from(appointmentBookingServicesTable)
        .innerJoin(appointmentResourcesTable, eq(appointmentBookingServicesTable.resourceId, appointmentResourcesTable.id))
        .where(and(
          eq(appointmentBookingServicesTable.active, true),
          eq(appointmentBookingServicesTable.isPublic, true),
          eq(appointmentResourcesTable.active, true),
        ))
        .orderBy(appointmentBookingServicesTable.sortOrder, appointmentBookingServicesTable.name)
    : [];
  res.json({
    enabled: settings.enabled && services.length > 0,
    shopName: shop?.shopName || "915motors",
    phone: shop?.phone || "",
    timeZone: settings.timeZone,
    confirmationPolicy: settings.confirmationPolicy,
    services,
  });
});

router.get("/availability", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "availability", 120, 5))) {
    tooManyRequests(res);
    return;
  }
  const serviceId = Number(req.query.serviceId);
  if (!Number.isSafeInteger(serviceId) || serviceId <= 0 ||
      typeof req.query.from !== "string" || typeof req.query.to !== "string") {
    res.status(400).json({ error: "Choose a service and a valid date range." });
    return;
  }
  try {
    res.json(await listAvailableBookingSlots({
      serviceId,
      from: req.query.from,
      to: req.query.to,
    }));
  } catch (error) {
    if (error instanceof BookingRequestError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }
});

router.post("/holds", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "hold", 12, 10))) {
    tooManyRequests(res);
    return;
  }
  const serviceId = Number(req.body?.serviceId);
  const startsAt = typeof req.body?.startsAt === "string" ? new Date(req.body.startsAt) : new Date(Number.NaN);
  if (!Number.isSafeInteger(serviceId) || serviceId <= 0 || Number.isNaN(startsAt.getTime())) {
    res.status(400).json({ error: "Choose a valid service and available time." });
    return;
  }
  try {
    const settings = await readBookingSettings();
    if (!settings.enabled) throw new BookingRequestError(404, "Online booking is not available.");
    const service = await readBookingService(serviceId, true);
    if (!service) throw new BookingRequestError(404, "This service is not available for online booking.");
    if (!isSlotWithinPolicy({ startsAt, durationMinutes: service.durationMinutes, settings })) {
      throw new BookingRequestError(409, "That time is outside the shop's booking hours or lead-time rules.");
    }
    const dateParts = localPartsForInstant(startsAt, settings.timeZone);
    if (dateParts.second !== 0) throw new BookingRequestError(400, "Choose an available time.");

    const slotDate = `${dateParts.year}-${String(dateParts.month).padStart(2, "0")}-${String(dateParts.day).padStart(2, "0")}`;
    const slots = await listAvailableBookingSlots({
      serviceId,
      from: slotDate,
      to: new Date(Date.parse(`${slotDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10),
    });
    if (!slots.slots.some((slot) => new Date(slot.startsAt).getTime() === startsAt.getTime())) {
      throw new BookingRequestError(409, "That time is no longer available. Choose another slot.");
    }

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + settings.holdMinutes * 60_000);
    await db.transaction(async (tx) => {
      await lockAndAssertAppointmentCapacity(tx, {
        resourceId: service.resourceId,
        startsAt,
        durationMinutes: service.durationMinutes,
        timeZone: settings.timeZone,
      });
      await tx.delete(appointmentBookingHoldsTable).where(lt(appointmentBookingHoldsTable.expiresAt, new Date()));
      await tx.insert(appointmentBookingHoldsTable).values({
        tokenHash: hashToken(token),
        serviceId,
        resourceId: service.resourceId,
        scheduledAt: startsAt,
        durationMinutes: service.durationMinutes,
        expiresAt,
      });
    });
    res.status(201).json({
      token,
      expiresAt: expiresAt.toISOString(),
      serviceName: service.name,
      startsAt: startsAt.toISOString(),
      timeZone: settings.timeZone,
    });
  } catch (error) {
    if (error instanceof BookingRequestError || error instanceof AppointmentCapacityError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }
});

router.post("/holds/:token/confirm", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "confirm", 8, 30))) {
    tooManyRequests(res);
    return;
  }
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  if (!validateToken(token)) {
    res.status(404).json({ error: "This booking hold is unavailable or expired." });
    return;
  }
  const body = req.body ?? {};
  if (typeof body.contactWebsite === "string" && body.contactWebsite.trim()) {
    res.status(400).json({ error: "Could not complete this booking." });
    return;
  }
  const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const vehicleYear = body.vehicleYear == null || body.vehicleYear === "" ? null : Number(body.vehicleYear);
  const vehicleMake = typeof body.vehicleMake === "string" ? body.vehicleMake.trim() : "";
  const vehicleModel = typeof body.vehicleModel === "string" ? body.vehicleModel.trim() : "";
  const licensePlate = typeof body.licensePlate === "string" ? body.licensePlate.trim().toUpperCase() : "";
  const emailIsValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
  const vehicleFieldsProvided = vehicleYear !== null || !!vehicleMake || !!vehicleModel || !!licensePlate;
  if (!firstName || firstName.length > 100 || !lastName || lastName.length > 100 ||
      !emailIsValid || phone.length > 40 ||
      (vehicleFieldsProvided && (!Number.isSafeInteger(vehicleYear) || vehicleYear! < 1900 ||
        vehicleYear! > new Date().getFullYear() + 1 || !vehicleMake || vehicleMake.length > 100 ||
        !vehicleModel || vehicleModel.length > 100 || licensePlate.length > 30))) {
    res.status(400).json({ error: "Enter your name, a valid email, and complete vehicle details if you add a vehicle." });
    return;
  }

  const manageToken = randomBytes(32).toString("base64url");
  let manageUrl: string;
  let shopName: string;
  try {
    manageUrl = managementUrl(req, manageToken);
    const [shop] = await db.select().from(shopSettingsTable).limit(1);
    shopName = shop?.shopName || "915motors";
  } catch {
    res.status(503).json({ error: "Online booking is temporarily unavailable. Please contact the shop." });
    return;
  }
  let created: {
    appointment: typeof appointmentsTable.$inferSelect;
    customerEmail: string;
    customerName: string;
    serviceName: string;
    timeZone: string;
    message: string;
  };
  try {
    created = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`appointment-customer:${email}`}, 0))`);
      const [hold] = await tx.select().from(appointmentBookingHoldsTable)
        .where(and(
          eq(appointmentBookingHoldsTable.tokenHash, hashToken(token)),
          gt(appointmentBookingHoldsTable.expiresAt, new Date()),
        ))
        .for("update");
      if (!hold) throw new BookingRequestError(404, "This booking hold is unavailable or expired.");

      const [settingsRow] = await tx.select().from(appointmentBookingSettingsTable)
        .where(eq(appointmentBookingSettingsTable.id, 1))
        .for("share");
      const settings = settingsRow ?? DEFAULT_BOOKING_SETTINGS;
      if (!settings.enabled) throw new BookingRequestError(409, "Online booking has been paused. Contact the shop.");

      const [service] = await tx.select({
        id: appointmentBookingServicesTable.id,
        resourceId: appointmentBookingServicesTable.resourceId,
        name: appointmentBookingServicesTable.name,
        description: appointmentBookingServicesTable.description,
        durationMinutes: appointmentBookingServicesTable.durationMinutes,
        active: appointmentBookingServicesTable.active,
        isPublic: appointmentBookingServicesTable.isPublic,
        resourceActive: appointmentResourcesTable.active,
      }).from(appointmentBookingServicesTable)
        .innerJoin(appointmentResourcesTable, eq(appointmentBookingServicesTable.resourceId, appointmentResourcesTable.id))
        .where(eq(appointmentBookingServicesTable.id, hold.serviceId))
        .for("share");
      if (!service?.active || !service.isPublic || !service.resourceActive ||
          hold.durationMinutes !== service.durationMinutes || hold.resourceId !== service.resourceId) {
        throw new BookingRequestError(409, "The service changed while you were booking. Please choose another time.");
      }
      const scheduledAt = new Date(hold.scheduledAt);
      if (!isSlotWithinPolicy({ startsAt: scheduledAt, durationMinutes: hold.durationMinutes, settings })) {
        throw new BookingRequestError(409, "The shop's booking hours changed. Please choose another time.");
      }
      await lockAndAssertAppointmentCapacity(tx, {
        resourceId: hold.resourceId,
        startsAt: scheduledAt,
        durationMinutes: hold.durationMinutes,
        timeZone: settings.timeZone,
        excludeHoldId: hold.id,
      });

      const [existingCustomer] = await tx.select().from(customersTable)
        .where(sql`lower(${customersTable.email}) = ${email}`)
        .limit(1);
      const [customer] = existingCustomer
        ? [existingCustomer]
        : await tx.insert(customersTable).values({
            firstName,
            lastName,
            email,
            phone: phone || null,
          }).returning();

      let vehicleId: number | null = null;
      if (vehicleFieldsProvided) {
        const [existingVehicle] = licensePlate
          ? await tx.select().from(vehiclesTable).where(and(
              eq(vehiclesTable.customerId, customer.id),
              sql`upper(${vehiclesTable.licensePlate}) = ${licensePlate}`,
            )).limit(1)
          : [];
        const [vehicle] = existingVehicle
          ? [existingVehicle]
          : await tx.insert(vehiclesTable).values({
              customerId: customer.id,
              year: vehicleYear!,
              make: vehicleMake,
              model: vehicleModel,
              licensePlate: licensePlate || null,
            }).returning();
        vehicleId = vehicle.id;
      }

      const status = settings.confirmationPolicy === "confirm" ? "confirmed" : "pending";
      const [appointment] = await tx.insert(appointmentsTable).values({
        customerId: customer.id,
        vehicleId,
        status,
        serviceType: service.name,
        description: service.description,
        scheduledAt,
        estimatedDuration: service.durationMinutes,
        bookingServiceId: service.id,
        bookingResourceId: service.resourceId,
        bookingSource: "website",
        bookingManageTokenHash: hashToken(manageToken),
        bookingManageTokenExpiresAt: new Date(scheduledAt.getTime() + 7 * 24 * 60 * 60_000),
      }).returning();
      await tx.delete(appointmentBookingHoldsTable).where(eq(appointmentBookingHoldsTable.id, hold.id));
      return {
        appointment,
        customerEmail: customer.email ?? email,
        customerName: `${customer.firstName} ${customer.lastName}`.trim(),
        serviceName: service.name,
        timeZone: settings.timeZone,
        message: status === "pending"
          ? "Your request is with the shop. They will confirm it shortly."
          : "Your appointment is confirmed.",
      };
    });
  } catch (error) {
    if (error instanceof BookingRequestError || error instanceof AppointmentCapacityError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }

  let emailSent = false;
  try {
    if (created.customerEmail) {
      emailSent = await attemptAppointmentEmail(sendTemplatedEmail, "appointment_booking_created", created.customerEmail, toEmailVars({
        customerName: created.customerName,
        shopName,
        serviceType: created.serviceName,
        scheduledAt: created.appointment.scheduledAt,
        timeZone: created.timeZone,
        manageUrl,
        status: created.appointment.status === "confirmed" ? "confirmed" : "pending",
      }));
      if (!emailSent) req.log?.warn({ appointmentId: created.appointment.id }, "Appointment booking email was not sent");
    }
  } catch (error) {
    req.log?.warn({ appointmentId: created.appointment.id, err: error }, "Appointment booking email failed");
  }

  res.status(201).json({
    appointmentId: created.appointment.id,
    status: created.appointment.status,
    serviceType: created.serviceName,
    scheduledAt: created.appointment.scheduledAt.toISOString(),
    manageUrl,
    emailSent,
    message: created.message,
  });
});

router.get("/manage/:token", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "manage", 40, 10))) {
    tooManyRequests(res);
    return;
  }
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  const appointment = await loadManageableAppointment(token);
  if (!appointment) {
    res.status(404).json({ error: "This appointment link is invalid or expired." });
    return;
  }
  const settings = await readBookingSettings();
  const serviceCanBeRescheduled = !!appointment.bookingServiceId &&
    settings.enabled && !!(await readBookingService(appointment.bookingServiceId, true));
  res.json(publicAppointmentSummary(appointment, settings.timeZone, undefined, serviceCanBeRescheduled));
});

router.post("/manage/:token", async (req, res): Promise<void> => {
  if (!(await allowRequest(req, "manage-write", 10, 30))) {
    tooManyRequests(res);
    return;
  }
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  if (!validateToken(token)) {
    res.status(404).json({ error: "This appointment link is invalid or expired." });
    return;
  }
  if (typeof req.body?.contactWebsite === "string" && req.body.contactWebsite.trim()) {
    res.status(400).json({ error: "Could not update this appointment." });
    return;
  }
  const action = req.body?.action;
  const requestedStart = typeof req.body?.startsAt === "string" ? new Date(req.body.startsAt) : null;
  if (!["cancel", "reschedule"].includes(action) ||
      (action === "reschedule" && (!requestedStart || Number.isNaN(requestedStart.getTime())))) {
    res.status(400).json({ error: "Choose cancellation or a valid new time." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [appointment] = await tx.select().from(appointmentsTable).where(and(
        eq(appointmentsTable.bookingManageTokenHash, hashToken(token)),
        gt(appointmentsTable.bookingManageTokenExpiresAt, new Date()),
      )).for("update");
      if (!appointment) throw new BookingRequestError(404, "This appointment link is invalid or expired.");
      if (!ACTIVE_STATUSES.has(appointment.status) || appointment.scheduledAt.getTime() <= Date.now()) {
        throw new BookingRequestError(409, "This appointment can no longer be changed online.");
      }

      if (action === "cancel") {
        const [updated] = await tx.update(appointmentsTable).set({
          status: "cancelled",
          bookingManageTokenHash: null,
          bookingManageTokenExpiresAt: null,
          updatedAt: new Date(),
        }).where(eq(appointmentsTable.id, appointment.id)).returning();
        return { appointment: updated, message: "The appointment was cancelled." };
      }

      if (!appointment.bookingServiceId || !appointment.bookingResourceId || !requestedStart) {
        throw new BookingRequestError(409, "This appointment cannot be rescheduled online. Contact the shop.");
      }
      const settings = await readBookingSettings();
      const service = await readBookingService(appointment.bookingServiceId, true);
      if (!settings.enabled || !service || service.resourceId !== appointment.bookingResourceId ||
          !isSlotWithinPolicy({ startsAt: requestedStart, durationMinutes: service.durationMinutes, settings })) {
        throw new BookingRequestError(409, "Choose an available time within the shop's booking rules.");
      }
      await lockAndAssertAppointmentCapacity(tx, {
        resourceId: service.resourceId,
        startsAt: requestedStart,
        durationMinutes: service.durationMinutes,
        timeZone: settings.timeZone,
        excludeAppointmentId: appointment.id,
      });
      const [updated] = await tx.update(appointmentsTable).set({
        scheduledAt: requestedStart,
        estimatedDuration: service.durationMinutes,
        bookingManageTokenExpiresAt: new Date(requestedStart.getTime() + 7 * 24 * 60 * 60_000),
        updatedAt: new Date(),
      }).where(eq(appointmentsTable.id, appointment.id)).returning();
      return { appointment: updated, message: "The appointment was rescheduled." };
    });
    const settings = await readBookingSettings();
    const [customer] = await db.select().from(customersTable).where(eq(customersTable.id, result.appointment.customerId));
    const [shop] = await db.select().from(shopSettingsTable).limit(1);
    let emailSent = false;
    if (customer?.email) {
      const emailTemplate = action === "cancel" ? "appointment_booking_cancelled" : "appointment_booking_updated";
      const emailVars: Record<string, string> = action === "cancel"
        ? {
            customerName: escapeHtml(customer.firstName),
            shopName: escapeHtml(shop?.shopName || "915motors"),
            serviceType: escapeHtml(result.appointment.serviceType),
            appointmentDateTime: escapeHtml(timeZoneDateTime(result.appointment.scheduledAt, settings.timeZone)),
          }
        : {
            customerName: escapeHtml(customer.firstName),
            shopName: escapeHtml(shop?.shopName || "915motors"),
            serviceType: escapeHtml(result.appointment.serviceType),
            appointmentDateTime: escapeHtml(timeZoneDateTime(result.appointment.scheduledAt, settings.timeZone)),
            bookingStatus: escapeHtml(result.appointment.status === "pending" ? "Request updated" : "Appointment updated"),
            manageUrl: escapeHtml(managementUrl(req, token)),
          };
      emailSent = await attemptAppointmentEmail(sendTemplatedEmail, emailTemplate, customer.email, emailVars);
      if (!emailSent) req.log?.warn({ appointmentId: result.appointment.id }, "Appointment update email was not sent");
    }
    res.json({
      ...publicAppointmentSummary(
        result.appointment,
        settings.timeZone,
        result.message,
        action === "reschedule" && !!result.appointment.bookingServiceId &&
          settings.enabled && !!(await readBookingService(result.appointment.bookingServiceId, true)),
      ),
      emailSent,
    });
  } catch (error) {
    if (error instanceof BookingRequestError || error instanceof AppointmentCapacityError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }
});

export default router;
