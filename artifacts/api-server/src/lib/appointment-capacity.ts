import { sql } from "drizzle-orm";
import { addCalendarDays, dateKeyForInstant } from "./booking-time.js";

export class AppointmentCapacityError extends Error {
  status = 409;
  constructor(message = "That time is no longer available. Choose another slot.") {
    super(message);
  }
}

type CapacityTransaction = {
  execute: (query: ReturnType<typeof sql>) => Promise<{ rows?: Array<Record<string, unknown>> }>;
};

export async function lockAndAssertAppointmentCapacity(
  tx: CapacityTransaction,
  input: {
    resourceId: number;
    startsAt: Date;
    durationMinutes: number;
    timeZone: string;
    excludeAppointmentId?: number;
    excludeHoldId?: number;
  },
): Promise<void> {
  const endAt = new Date(input.startsAt.getTime() + input.durationMinutes * 60_000);
  const localDates = new Set([
    dateKeyForInstant(input.startsAt, input.timeZone),
    dateKeyForInstant(new Date(endAt.getTime() - 1), input.timeZone),
  ]);
  for (const dateKey of [...localDates].sort()) {
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(${`appointment:${input.resourceId}:${dateKey}`}, 0))
    `);
  }

  const resourceResult = await tx.execute(sql`
    SELECT capacity, active
    FROM appointment_resources
    WHERE id = ${input.resourceId}
    FOR SHARE
  `);
  const resource = resourceResult.rows?.[0];
  if (!resource || resource.active !== true) throw new AppointmentCapacityError("That booking resource is no longer active.");
  const capacity = Number(resource.capacity);

  const appointmentCount = await tx.execute(sql`
    SELECT count(*)::integer AS count
    FROM appointments
    WHERE status IN ('pending', 'scheduled', 'confirmed', 'in_progress')
      AND scheduled_at < ${endAt}
      AND scheduled_at + (COALESCE(estimated_duration, 60) * interval '1 minute') > ${input.startsAt}
      AND (booking_resource_id = ${input.resourceId} OR booking_resource_id IS NULL)
      AND (${input.excludeAppointmentId ?? null}::integer IS NULL OR id <> ${input.excludeAppointmentId ?? null})
  `);
  const holdCount = await tx.execute(sql`
    SELECT count(*)::integer AS count
    FROM appointment_booking_holds
    WHERE resource_id = ${input.resourceId}
      AND expires_at > now()
      AND scheduled_at < ${endAt}
      AND scheduled_at + (duration_minutes * interval '1 minute') > ${input.startsAt}
      AND (${input.excludeHoldId ?? null}::integer IS NULL OR id <> ${input.excludeHoldId ?? null})
  `);
  const appointments = Number(appointmentCount.rows?.[0]?.count ?? 0);
  const holds = Number(holdCount.rows?.[0]?.count ?? 0);
  if (appointments + holds >= capacity) throw new AppointmentCapacityError();
}

export function appointmentDatesBetween(startsAt: Date, durationMinutes: number, timeZone: string): string[] {
  const first = dateKeyForInstant(startsAt, timeZone);
  const last = dateKeyForInstant(new Date(startsAt.getTime() + durationMinutes * 60_000 - 1), timeZone);
  return first === last ? [first] : [first, addCalendarDays(first, 1), last].filter((value, index, all) => all.indexOf(value) === index);
}
