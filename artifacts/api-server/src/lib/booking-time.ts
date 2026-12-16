import type { BookingWorkHours } from "@workspace/db";

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = typeof WEEKDAYS[number];

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const timeZoneFormatters = new Map<string, Intl.DateTimeFormat>();
const validTimeZones = new Map<string, boolean>();

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  const cached = validTimeZones.get(timeZone);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    validTimeZones.set(timeZone, true);
    return true;
  } catch {
    validTimeZones.set(timeZone, false);
    return false;
  }
}

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function addCalendarDays(dateKey: string, amount: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function dateKeyForInstant(instant: Date, timeZone: string): string {
  const parts = localPartsForInstant(instant, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function localPartsForInstant(instant: Date, timeZone: string): LocalDateTimeParts {
  let formatter = timeZoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (timeZoneFormatters.size >= 64) {
      timeZoneFormatters.delete(timeZoneFormatters.keys().next().value!);
    }
    timeZoneFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

export function localWeekday(dateKey: string): Weekday {
  const [year, month, day] = dateKey.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

function matchesLocalParts(parts: LocalDateTimeParts, target: LocalDateTimeParts): boolean {
  return parts.year === target.year && parts.month === target.month && parts.day === target.day &&
    parts.hour === target.hour && parts.minute === target.minute && parts.second === target.second;
}

/**
 * Convert a shop-local wall time to an instant. Nonexistent DST times return
 * null; repeated fall-back times choose the earlier instant deterministically.
 */
export function wallClockToInstant(dateKey: string, clock: string, timeZone: string): Date | null {
  if (!isValidDateKey(dateKey) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock) || !isValidTimeZone(timeZone)) return null;
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hour, minute] = clock.split(":").map(Number);
  const target = { year, month, day, hour, minute, second: 0 };
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetCacheKey = `${timeZone}:${dateKey}`;
  let offsets = localDateOffsetCache.get(offsetCacheKey);
  if (!offsets) {
    const discoveredOffsets = new Set<number>();
    for (const hours of [-24, 0, 24]) {
      const sample = naive + hours * 60 * 60 * 1000;
      const sampleParts = localPartsForInstant(new Date(sample), timeZone);
      const representedAsUtc = Date.UTC(
        sampleParts.year, sampleParts.month - 1, sampleParts.day,
        sampleParts.hour, sampleParts.minute, sampleParts.second,
      );
      discoveredOffsets.add(representedAsUtc - sample);
    }
    offsets = [...discoveredOffsets];
    if (localDateOffsetCache.size >= 512) {
      localDateOffsetCache.delete(localDateOffsetCache.keys().next().value!);
    }
    localDateOffsetCache.set(offsetCacheKey, offsets);
  }

  const candidates = offsets
    .map((offset) => new Date(naive - offset))
    .filter((candidate) => matchesLocalParts(localPartsForInstant(candidate, timeZone), target))
    .sort((a, b) => a.getTime() - b.getTime());
  return candidates[0] ?? null;
}

const localDateOffsetCache = new Map<string, number[]>();

export function validateWorkingHours(value: unknown): value is BookingWorkHours {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const hours = value as Record<string, unknown>;
  if (!WEEKDAYS.every((day) => Array.isArray(hours[day])) ||
      Object.keys(hours).some((day) => !WEEKDAYS.includes(day as Weekday))) return false;

  return WEEKDAYS.every((day) => {
    const windows = hours[day] as unknown[];
    if (windows.length > 6) return false;
    const parsed = windows.map((window) => {
      if (!window || typeof window !== "object" || Array.isArray(window)) return null;
      const item = window as Record<string, unknown>;
      if (typeof item.start !== "string" || typeof item.end !== "string" ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.start) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.end)) return null;
      const start = Number(item.start.slice(0, 2)) * 60 + Number(item.start.slice(3));
      const end = Number(item.end.slice(0, 2)) * 60 + Number(item.end.slice(3));
      return end > start ? { start, end } : null;
    });
    if (parsed.some((window) => !window)) return false;
    const sorted = [...parsed as Array<{ start: number; end: number }>].sort((a, b) => a.start - b.start);
    return sorted.every((window, index) => index === 0 || sorted[index - 1].end <= window.start);
  });
}

export function isValidHolidayList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 366 &&
    value.every(isValidDateKey) && new Set(value).size === value.length;
}

export function isSlotWithinPolicy(input: {
  startsAt: Date;
  durationMinutes: number;
  settings: {
    timeZone: string;
    workingHours: BookingWorkHours;
    holidays: string[];
    minimumLeadMinutes: number;
    maximumDaysAhead: number;
    slotIntervalMinutes: number;
  };
  now?: Date;
}): boolean {
  const { startsAt, durationMinutes, settings } = input;
  if (!Number.isFinite(startsAt.getTime()) || durationMinutes < 5 || durationMinutes > 1440) return false;
  const parts = localPartsForInstant(startsAt, settings.timeZone);
  const dateKey = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  if (settings.holidays.includes(dateKey) || parts.second !== 0) return false;
  const localStart = parts.hour * 60 + parts.minute;
  if (localStart % settings.slotIntervalMinutes !== 0) return false;
  const weekday = localWeekday(dateKey);
  const fitsWorkingWindow = settings.workingHours[weekday]?.some((window) => {
    const start = Number(window.start.slice(0, 2)) * 60 + Number(window.start.slice(3));
    const end = Number(window.end.slice(0, 2)) * 60 + Number(window.end.slice(3));
    return localStart >= start && localStart + durationMinutes <= end;
  });
  if (!fitsWorkingWindow) return false;

  const now = input.now ?? new Date();
  const leadTime = settings.minimumLeadMinutes * 60_000;
  const currentDay = dateKeyForInstant(now, settings.timeZone);
  const calendarDaysAhead = Math.round(
    (Date.parse(`${dateKey}T00:00:00Z`) - Date.parse(`${currentDay}T00:00:00Z`)) / 86_400_000,
  );
  return startsAt.getTime() >= now.getTime() + leadTime &&
    calendarDaysAhead >= 0 && calendarDaysAhead <= settings.maximumDaysAhead;
}
