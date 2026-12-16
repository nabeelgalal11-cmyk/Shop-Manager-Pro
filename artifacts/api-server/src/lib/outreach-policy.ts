export type OutreachChannel = "sms" | "email";

export type OutreachEligibilityCustomer = {
  email?: string | null;
  phone?: string | null;
  smsMarketingConsent?: boolean | null;
  smsOptOut?: string | null;
  emailMarketingConsent?: boolean | null;
  emailMarketingOptOut?: boolean | null;
};

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

/** Convert a local wall-clock date/time to UTC, including DST transitions. */
export function localDateTimeToUtc(
  date: string,
  time: string,
  timeZone: string,
): Date {
  if (!isValidTimeZone(timeZone)) throw new Error("Invalid IANA time zone");
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!dateMatch || !timeMatch) throw new Error("Invalid local date or time");

  const [, year, month, day] = dateMatch;
  const [, hour, minute] = timeMatch;
  const desiredUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  let candidate = desiredUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = localParts(new Date(candidate), timeZone);
    const representedUtc = Date.UTC(
      actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second,
    );
    const correction = desiredUtc - representedUtc;
    if (correction === 0) break;
    candidate += correction;
  }
  const result = new Date(candidate);
  const actual = localParts(result, timeZone);
  if (
    actual.year !== Number(year) || actual.month !== Number(month) || actual.day !== Number(day) ||
    actual.hour !== Number(hour) || actual.minute !== Number(minute)
  ) {
    throw new Error("The requested local time does not exist in this time zone");
  }
  return result;
}

export function dateAtOffset(
  eventDate: Date,
  offsetMinutes: number,
  timeZone: string,
  isAllDayEvent = false,
): Date {
  if (!Number.isFinite(offsetMinutes) || !Number.isInteger(offsetMinutes)) {
    throw new Error("Schedule offset must be whole minutes");
  }
  if (!isValidTimeZone(timeZone)) throw new Error("Invalid IANA time zone");
  if (!isAllDayEvent) return new Date(eventDate.getTime() + offsetMinutes * 60_000);
  const { year, month, day } = localParts(eventDate, timeZone);
  const localEvent = localDateTimeToUtc(
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    "09:00",
    timeZone,
  );
  return new Date(localEvent.getTime() + offsetMinutes * 60_000);
}

export function moveIntoSendWindow(
  scheduledAt: Date,
  timeZone: string,
  windowStart: string,
  windowEnd: string,
): Date {
  if (!isValidTimeZone(timeZone)) throw new Error("Invalid IANA time zone");
  const start = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(windowStart);
  const end = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(windowEnd);
  if (!start || !end || windowStart >= windowEnd) throw new Error("Invalid delivery window");

  const parts = localParts(scheduledAt, timeZone);
  const localDate = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const localTime = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  if (localTime < windowStart) return firstValidLocalTime(localDate, windowStart, windowEnd, timeZone);
  if (localTime < windowEnd) return scheduledAt;

  const nextDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const nextLocalDate = `${nextDay.getUTCFullYear()}-${String(nextDay.getUTCMonth() + 1).padStart(2, "0")}-${String(nextDay.getUTCDate()).padStart(2, "0")}`;
  return firstValidLocalTime(nextLocalDate, windowStart, windowEnd, timeZone);
}

function firstValidLocalTime(date: string, start: string, end: string, timeZone: string): Date {
  const [startHour, startMinute] = start.split(":").map(Number);
  const [endHour, endMinute] = end.split(":").map(Number);
  const startTotal = startHour * 60 + startMinute;
  const endTotal = endHour * 60 + endMinute;
  for (let minute = startTotal; minute < endTotal; minute += 1) {
    const candidate = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    try {
      return localDateTimeToUtc(date, candidate, timeZone);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("does not exist")) throw error;
    }
  }
  const nextDate = new Date(`${date}T12:00:00Z`);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const nextLocalDate = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, "0")}-${String(nextDate.getUTCDate()).padStart(2, "0")}`;
  return localDateTimeToUtc(nextLocalDate, start, timeZone);
}

export function getOutreachEligibility(
  customer: OutreachEligibilityCustomer,
  channel: OutreachChannel,
): { eligible: boolean; reason?: string } {
  if (channel === "sms") {
    if (customer.smsOptOut === "true") return { eligible: false, reason: "sms_opt_out" };
    if (!customer.smsMarketingConsent) return { eligible: false, reason: "sms_consent_missing" };
    if (!customer.phone?.trim()) return { eligible: false, reason: "phone_missing" };
    return { eligible: true };
  }
  if (customer.emailMarketingOptOut) return { eligible: false, reason: "email_opt_out" };
  if (!customer.emailMarketingConsent) return { eligible: false, reason: "email_consent_missing" };
  if (!customer.email?.trim()) return { eligible: false, reason: "email_missing" };
  return { eligible: true };
}

export function getFrequencySuppressionReason(
  sentInLast7Days: number,
  sentInLast30Days: number,
): "frequency_7_day" | "frequency_30_day" | null {
  if (sentInLast7Days >= 1) return "frequency_7_day";
  if (sentInLast30Days >= 3) return "frequency_30_day";
  return null;
}

export function renderOutreachTemplate(
  template: string,
  values: Record<string, string | number | null | undefined>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key];
    return value == null ? "" : String(value);
  });
}

export function escapeOutreachHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}
