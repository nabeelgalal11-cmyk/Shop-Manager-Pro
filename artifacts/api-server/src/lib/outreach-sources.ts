import {
  appointmentsTable,
  customersTable,
  db,
  declinedWorkRecommendationsTable,
  outreachCampaignsTable,
  remindersTable,
  vehiclesTable,
} from "@workspace/db";
import { and, eq, gt, inArray, isNotNull } from "drizzle-orm";
import {
  dateAtOffset,
  isValidTimeZone,
  localDateTimeToUtc,
  moveIntoSendWindow,
  renderOutreachTemplate,
} from "./outreach-policy.js";

export type OutreachCandidate = {
  eventKey: string;
  campaignId: number;
  sourceType: "service_due" | "appointment" | "declined_work";
  sourceId: number;
  customerId: number;
  customerName: string;
  vehicleId: number | null;
  vehicleInfo: string | null;
  email: string | null;
  phone: string | null;
  smsMarketingConsent: boolean;
  smsOptOut: string | null;
  emailMarketingConsent: boolean;
  emailMarketingOptOut: boolean;
  timeZone: string;
  scheduledAt: Date;
  subject: string | null;
  body: string;
};

type Campaign = typeof outreachCampaignsTable.$inferSelect;

function fullName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim();
}

function vehicleName(vehicle: { year: number; make: string; model: string } | null): string | null {
  return vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model}` : null;
}

function formatDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function prepareCandidate(
  campaign: Campaign,
  source: {
    sourceType: OutreachCandidate["sourceType"];
    sourceId: number;
    customer: typeof customersTable.$inferSelect;
    vehicle: { id: number; year: number; make: string; model: string } | null;
    eventDate: Date;
    allDay?: boolean;
    values: Record<string, string | number | null | undefined>;
  },
): OutreachCandidate {
  const timeZone = source.customer.timeZone || campaign.timeZone;
  if (!isValidTimeZone(timeZone)) throw new Error(`Campaign ${campaign.id} has an invalid time zone`);
  const localEvent = source.allDay
    ? localDateTimeToUtc(
        String(source.values.dueDate),
        "09:00",
        timeZone,
      )
    : source.eventDate;
  const scheduledAt = moveIntoSendWindow(
    dateAtOffset(localEvent, campaign.offsetMinutes, timeZone),
    timeZone,
    campaign.sendWindowStart,
    campaign.sendWindowEnd,
  );
  const values = {
    customerName: fullName(source.customer.firstName, source.customer.lastName),
    customerFirstName: source.customer.firstName,
    vehicleInfo: vehicleName(source.vehicle) || "",
    shopName: "915motors",
    ...source.values,
  };
  const subject = campaign.channel === "email"
    ? renderOutreachTemplate(campaign.subject || "", values).replace(/[\r\n]+/g, " ").trim()
    : null;
  let body = renderOutreachTemplate(campaign.body, values);
  if (campaign.channel === "sms" && !/\bSTOP\b/i.test(body)) {
    body = `${body.trim()}\nReply STOP to stop.`;
  }
  return {
    eventKey: `${campaign.id}:${source.sourceType}:${source.sourceId}`,
    campaignId: campaign.id,
    sourceType: source.sourceType,
    sourceId: source.sourceId,
    customerId: source.customer.id,
    customerName: fullName(source.customer.firstName, source.customer.lastName),
    vehicleId: source.vehicle?.id ?? null,
    vehicleInfo: vehicleName(source.vehicle),
    email: source.customer.email,
    phone: source.customer.phone,
    smsMarketingConsent: source.customer.smsMarketingConsent,
    smsOptOut: source.customer.smsOptOut,
    emailMarketingConsent: source.customer.emailMarketingConsent,
    emailMarketingOptOut: source.customer.emailMarketingOptOut,
    timeZone,
    scheduledAt,
    subject,
    body,
  };
}

export async function getCampaignCandidates(
  campaign: Campaign,
  now = new Date(),
): Promise<OutreachCandidate[]> {
  if (campaign.triggerType === "service_due") {
    const rows = await db.select({
      reminder: remindersTable,
      customer: customersTable,
      vehicle: vehiclesTable,
    })
      .from(remindersTable)
      .innerJoin(customersTable, eq(customersTable.id, remindersTable.customerId))
      .leftJoin(vehiclesTable, eq(vehiclesTable.id, remindersTable.vehicleId))
      .where(eq(remindersTable.sent, false))
      .orderBy(remindersTable.dueDate)
      .limit(5000);
    return rows.map(({ reminder, customer, vehicle }) => prepareCandidate(campaign, {
      sourceType: "service_due",
      sourceId: reminder.id,
      customer,
      vehicle,
      eventDate: localDateTimeToUtc(reminder.dueDate, "09:00", customer.timeZone || campaign.timeZone),
      allDay: true,
      values: {
        serviceType: reminder.serviceType,
        dueDate: reminder.dueDate,
        dueMileage: reminder.dueMileage == null ? "" : reminder.dueMileage,
      },
    }));
  }

  if (campaign.triggerType === "appointment") {
    const rows = await db.select({
      appointment: appointmentsTable,
      customer: customersTable,
      vehicle: vehiclesTable,
    })
      .from(appointmentsTable)
      .innerJoin(customersTable, eq(customersTable.id, appointmentsTable.customerId))
      .leftJoin(vehiclesTable, eq(vehiclesTable.id, appointmentsTable.vehicleId))
      .where(and(
        inArray(appointmentsTable.status, ["scheduled", "confirmed"]),
        gt(appointmentsTable.scheduledAt, now),
      ))
      .orderBy(appointmentsTable.scheduledAt)
      .limit(5000);
    return rows.map(({ appointment, customer, vehicle }) => prepareCandidate(campaign, {
      sourceType: "appointment",
      sourceId: appointment.id,
      customer,
      vehicle,
      eventDate: appointment.scheduledAt,
      values: {
        serviceType: appointment.serviceType,
        appointmentDateTime: formatDateTime(appointment.scheduledAt, customer.timeZone || campaign.timeZone),
        description: appointment.description || "",
      },
    }));
  }

  const rows = await db.select({
    recommendation: declinedWorkRecommendationsTable,
    customer: customersTable,
    vehicle: vehiclesTable,
  })
    .from(declinedWorkRecommendationsTable)
    .innerJoin(customersTable, eq(customersTable.id, declinedWorkRecommendationsTable.customerId))
    .innerJoin(vehiclesTable, eq(vehiclesTable.id, declinedWorkRecommendationsTable.vehicleId))
    .where(and(
      inArray(declinedWorkRecommendationsTable.status, ["open", "deferred"]),
      isNotNull(declinedWorkRecommendationsTable.nextFollowUpAt),
    ))
    .orderBy(declinedWorkRecommendationsTable.nextFollowUpAt)
    .limit(5000);
  return rows.flatMap(({ recommendation, customer, vehicle }) => {
    if (!recommendation.nextFollowUpAt) return [];
    return [prepareCandidate(campaign, {
      sourceType: "declined_work",
      sourceId: recommendation.id,
      customer,
      vehicle,
      eventDate: recommendation.nextFollowUpAt,
      values: {
        serviceType: recommendation.descriptionSnapshot,
        description: recommendation.descriptionSnapshot,
        followUpDate: formatDateTime(recommendation.nextFollowUpAt, customer.timeZone || campaign.timeZone),
      },
    })];
  });
}
