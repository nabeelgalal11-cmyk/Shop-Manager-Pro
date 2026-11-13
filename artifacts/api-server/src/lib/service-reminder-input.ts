import { z } from "zod";
import { CreateReminderBody } from "@workspace/api-zod";

// Keep calendar dates as dates, not instants; reject JS Date's silent rollover.
export const reminderInputSchema = CreateReminderBody.extend({
  customerId: z.number().int().positive(),
  vehicleId: z.number().int().positive().nullish(),
  repairOrderId: z.number().int().positive().optional(),
  serviceType: z.string().trim().min(1),
  dueMileage: z.number().int().min(0).max(2147483647).nullish(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "Enter a valid due date"),
});

export function nextReminderState(
  current: { dueDate: string; dueMileage: number | null; labelPrinted: boolean; sent: boolean; sentAt: Date | null },
  input: { dueDate: string; dueMileage?: number | null; labelPrinted?: boolean; sent?: boolean },
) {
  const changed = current.dueDate !== input.dueDate || current.dueMileage !== (input.dueMileage ?? null);
  const sent = input.sent ?? (changed ? false : current.sent);
  return {
    // Changing the label's contents requires printing it again.
    labelPrinted: changed ? false : (input.labelPrinted ?? current.labelPrinted),
    sent,
    sentAt: sent ? (current.sentAt ?? new Date()) : null,
  };
}
