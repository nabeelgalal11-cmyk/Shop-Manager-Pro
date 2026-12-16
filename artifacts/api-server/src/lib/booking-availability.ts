import {
  appointmentsTable,
  appointmentBookingHoldsTable,
  appointmentBookingServicesTable,
  appointmentBookingSettingsTable,
  appointmentResourcesTable,
  db,
} from "@workspace/db";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  addCalendarDays,
  dateKeyForInstant,
  isSlotWithinPolicy,
  isValidDateKey,
  localWeekday,
  wallClockToInstant,
} from "./booking-time.js";

export const DEFAULT_BOOKING_SETTINGS = {
  id: 1,
  enabled: false,
  timeZone: "America/New_York",
  workingHours: {
    monday: [{ start: "09:00", end: "17:00" }],
    tuesday: [{ start: "09:00", end: "17:00" }],
    wednesday: [{ start: "09:00", end: "17:00" }],
    thursday: [{ start: "09:00", end: "17:00" }],
    friday: [{ start: "09:00", end: "17:00" }],
    saturday: [],
    sunday: [],
  },
  holidays: [] as string[],
  minimumLeadMinutes: 120,
  maximumDaysAhead: 60,
  slotIntervalMinutes: 30,
  holdMinutes: 5,
  confirmationPolicy: "request",
  defaultResourceId: null,
  updatedById: null,
  updatedAt: new Date(0),
};

export class BookingRequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function readBookingSettings() {
  const [row] = await db.select().from(appointmentBookingSettingsTable).where(
    sql`${appointmentBookingSettingsTable.id} = 1`,
  );
  return row ?? DEFAULT_BOOKING_SETTINGS;
}

export async function readBookingService(serviceId: number, publicOnly = true) {
  const [row] = await db
    .select({
      id: appointmentBookingServicesTable.id,
      resourceId: appointmentBookingServicesTable.resourceId,
      name: appointmentBookingServicesTable.name,
      description: appointmentBookingServicesTable.description,
      durationMinutes: appointmentBookingServicesTable.durationMinutes,
      isPublic: appointmentBookingServicesTable.isPublic,
      active: appointmentBookingServicesTable.active,
      sortOrder: appointmentBookingServicesTable.sortOrder,
      resourceName: appointmentResourcesTable.name,
      resourceCapacity: appointmentResourcesTable.capacity,
      resourceActive: appointmentResourcesTable.active,
    })
    .from(appointmentBookingServicesTable)
    .innerJoin(appointmentResourcesTable, sql`${appointmentBookingServicesTable.resourceId} = ${appointmentResourcesTable.id}`)
    .where(and(
      eq(appointmentBookingServicesTable.id, serviceId),
      eq(appointmentBookingServicesTable.active, true),
      eq(appointmentResourcesTable.active, true),
      ...(publicOnly ? [eq(appointmentBookingServicesTable.isPublic, true)] : []),
    ));
  return row ?? null;
}

function intervalsOverlap(firstStart: number, firstEnd: number, secondStart: number, secondEnd: number) {
  return firstStart < secondEnd && firstEnd > secondStart;
}

export async function listAvailableBookingSlots(input: {
  serviceId: number;
  from: string;
  to: string;
  now?: Date;
}) {
  if (!isValidDateKey(input.from) || !isValidDateKey(input.to) || input.from >= input.to) {
    throw new BookingRequestError(400, "Choose a valid date range.");
  }
  const settings = await readBookingSettings();
  if (!settings.enabled) throw new BookingRequestError(404, "Online booking is not available.");
  const service = await readBookingService(input.serviceId, true);
  if (!service) throw new BookingRequestError(404, "This service is not available for online booking.");

  const dateCount = Math.round(
    (Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000,
  );
  if (dateCount > 31) throw new BookingRequestError(400, "Choose no more than 31 days at a time.");

  const firstDay = wallClockToInstant(input.from, "00:00", settings.timeZone);
  const lastDay = wallClockToInstant(input.to, "00:00", settings.timeZone);
  if (!firstDay || !lastDay) throw new BookingRequestError(400, "Could not interpret that date in the shop time zone.");
  const queryStart = new Date(firstDay.getTime() - 24 * 60 * 60_000);
  const queryEnd = new Date(lastDay.getTime() + 24 * 60 * 60_000);
  const activeStatuses = ["pending", "scheduled", "confirmed", "in_progress"];

  const [appointments, holds] = await Promise.all([
    db.select({
      startsAt: appointmentsTable.scheduledAt,
      duration: appointmentsTable.estimatedDuration,
      resourceId: appointmentsTable.bookingResourceId,
    }).from(appointmentsTable).where(and(
      inArray(appointmentsTable.status, activeStatuses),
      gte(appointmentsTable.scheduledAt, queryStart),
      lt(appointmentsTable.scheduledAt, queryEnd),
    )),
    db.select({
      startsAt: appointmentBookingHoldsTable.scheduledAt,
      duration: appointmentBookingHoldsTable.durationMinutes,
      resourceId: appointmentBookingHoldsTable.resourceId,
    }).from(appointmentBookingHoldsTable).where(and(
      eq(appointmentBookingHoldsTable.resourceId, service.resourceId),
      gte(appointmentBookingHoldsTable.scheduledAt, queryStart),
      lt(appointmentBookingHoldsTable.scheduledAt, queryEnd),
      sql`${appointmentBookingHoldsTable.expiresAt} > now()`,
    )),
  ]);

  const now = input.now ?? new Date();
  const slots: Array<{ startsAt: string; endsAt: string; remainingCapacity: number }> = [];
  for (let dateKey = input.from; dateKey < input.to; dateKey = addCalendarDays(dateKey, 1)) {
    if (settings.holidays.includes(dateKey)) continue;
    const windows = settings.workingHours[localWeekday(dateKey)] ?? [];
    for (const window of windows) {
      const startMinute = Number(window.start.slice(0, 2)) * 60 + Number(window.start.slice(3));
      const endMinute = Number(window.end.slice(0, 2)) * 60 + Number(window.end.slice(3));
      for (
        let minute = startMinute;
        minute + service.durationMinutes <= endMinute;
        minute += settings.slotIntervalMinutes
      ) {
        const clock = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
        const startsAt = wallClockToInstant(dateKey, clock, settings.timeZone);
        if (!startsAt || !isSlotWithinPolicy({
          startsAt,
          durationMinutes: service.durationMinutes,
          settings,
          now,
        })) continue;
        const endsAt = startsAt.getTime() + service.durationMinutes * 60_000;
        const activeAppointments = appointments.filter((appointment) =>
          (appointment.resourceId === null || appointment.resourceId === service.resourceId) &&
          intervalsOverlap(
            new Date(appointment.startsAt).getTime(),
            new Date(appointment.startsAt).getTime() + (appointment.duration ?? 60) * 60_000,
            startsAt.getTime(),
            endsAt,
          ),
        ).length;
        const activeHolds = holds.filter((hold) =>
          intervalsOverlap(
            new Date(hold.startsAt).getTime(),
            new Date(hold.startsAt).getTime() + hold.duration * 60_000,
            startsAt.getTime(),
            endsAt,
          ),
        ).length;
        const remainingCapacity = service.resourceCapacity - activeAppointments - activeHolds;
        if (remainingCapacity > 0) {
          slots.push({
            startsAt: startsAt.toISOString(),
            endsAt: new Date(endsAt).toISOString(),
            remainingCapacity,
          });
        }
      }
    }
  }
  return { timeZone: settings.timeZone, slots };
}

export function localDateRangeForInstant(startsAt: Date, timeZone: string) {
  const day = dateKeyForInstant(startsAt, timeZone);
  return { from: day, to: addCalendarDays(day, 1) };
}
