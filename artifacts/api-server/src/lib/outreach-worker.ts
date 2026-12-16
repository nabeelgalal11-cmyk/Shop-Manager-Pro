import {
  appointmentsTable,
  customersTable,
  db,
  declinedWorkRecommendationsTable,
  outreachCampaignsTable,
  outreachDeliveriesTable,
  outreachWorkerStateTable,
  remindersTable,
} from "@workspace/db";
import {
  and,
  eq,
  gte,
  gt,
  inArray,
  isNotNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { logger } from "./logger.js";
import { sendOutreachEmail, escapeHtml } from "./email.js";
import { sendSms, normalizePhone } from "./sms.js";
import {
  escapeOutreachHtml,
  getFrequencySuppressionReason,
  getOutreachEligibility,
} from "./outreach-policy.js";
import { getCampaignCandidates, type OutreachCandidate } from "./outreach-sources.js";
import { createUnsubscribeToken } from "./outreach-tokens.js";

const MAX_DELIVERIES_PER_RUN = 100;
const MAX_ATTEMPTS = 3;
const LEASE_MS = 5 * 60_000;
const RESEND_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60_000;
const ALLOWED_DELIVERY_STATES = ["sent", "delivered", "unknown"] as const;
type OutreachProviders = {
  sendSms: typeof sendSms;
  sendEmail: typeof sendOutreachEmail;
};
let outreachProviders: OutreachProviders = {
  sendSms,
  sendEmail: sendOutreachEmail,
};

type Campaign = typeof outreachCampaignsTable.$inferSelect;
type Delivery = typeof outreachDeliveriesTable.$inferSelect;

export type OutreachWorkerResult = {
  reconciled: number;
  processed: number;
  sent: number;
  failed: number;
  suppressed: number;
  unknown: number;
  rescheduled: number;
};

export function setOutreachProviderAdaptersForTest(
  adapters: Partial<OutreachProviders>,
): () => void {
  const previous = outreachProviders;
  outreachProviders = { ...previous, ...adapters };
  return () => {
    outreachProviders = previous;
  };
}

export async function previewOutreachCampaign(campaign: Campaign) {
  const candidates = await getCampaignCandidates(campaign);
  const counts = await getFrequencyCounts(
    [...new Set(candidates.map((candidate) => candidate.customerId))],
    new Date(),
  );
  const suppressed: Record<string, number> = {};
  const samples: Array<{
    customerName: string;
    vehicleInfo: string | null;
    subject: string | null;
    body: string;
    scheduledAt: Date;
    timeZone: string;
  }> = [];
  let eligible = 0;

  for (const candidate of candidates) {
    const reason = await getCandidateSuppressionReason(
      candidate,
      campaign.channel,
      counts.get(candidate.customerId) || { sentInLast7Days: 0, sentInLast30Days: 0 },
    );
    if (reason) {
      suppressed[reason] = (suppressed[reason] || 0) + 1;
      continue;
    }
    eligible += 1;
    if (samples.length < 5) {
      samples.push({
        customerName: candidate.customerName,
        vehicleInfo: candidate.vehicleInfo,
        subject: candidate.subject,
        body: candidate.body,
        scheduledAt: candidate.scheduledAt,
        timeZone: candidate.timeZone,
      });
    }
  }
  return { total: candidates.length, eligible, suppressed, samples };
}

export async function processOutreachWorker(): Promise<OutreachWorkerResult> {
  const startedAt = new Date();
  await db.update(outreachWorkerStateTable).set({
    lastStartedAt: startedAt,
    lastError: null,
    updatedAt: startedAt,
  }).where(eq(outreachWorkerStateTable.id, 1));

  try {
    const reconciled = await reconcileActiveCampaigns(startedAt);
    // A process that died while a provider call was in flight cannot safely
    // retry the delivery; let a late provider callback resolve it if possible.
    await db.update(outreachDeliveriesTable).set({
      status: "unknown",
      failureReason: "Worker stopped before confirming the provider result",
      leaseExpiresAt: null,
      updatedAt: startedAt,
    }).where(and(
      eq(outreachDeliveriesTable.status, "sending"),
      isNotNull(outreachDeliveriesTable.leaseExpiresAt),
      lte(outreachDeliveriesTable.leaseExpiresAt, startedAt),
    ));

    const result: OutreachWorkerResult = {
      reconciled,
      processed: 0,
      sent: 0,
      failed: 0,
      suppressed: 0,
      unknown: 0,
      rescheduled: 0,
    };
    while (result.processed < MAX_DELIVERIES_PER_RUN) {
      const claimed = await claimDueDeliveries(
        1,
        new Date(),
      );
      if (claimed.length === 0) break;
      for (const delivery of claimed) {
        result.processed += 1;
        const outcome = await processDelivery(delivery);
        result[outcome] += 1;
      }
    }

    await db.update(outreachWorkerStateTable).set({
      lastCompletedAt: new Date(),
      lastError: null,
      updatedAt: new Date(),
    }).where(eq(outreachWorkerStateTable.id, 1));
    logger.info(result, "Outreach worker run completed");
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown outreach worker error";
    await db.update(outreachWorkerStateTable).set({
      lastError: message.slice(0, 1000),
      updatedAt: new Date(),
    }).where(eq(outreachWorkerStateTable.id, 1));
    logger.error({ error: message }, "Outreach worker run failed");
    throw error;
  }
}

async function reconcileActiveCampaigns(now: Date): Promise<number> {
  const campaigns = await db.select().from(outreachCampaignsTable).where(and(
    eq(outreachCampaignsTable.status, "active"),
    isNotNull(outreachCampaignsTable.approvedAt),
  ));
  let reconciled = 0;
  for (const campaign of campaigns) {
    const candidates = await getCampaignCandidates(campaign, now);
    const candidateKeys = new Set(candidates.map((candidate) => candidate.eventKey));
    for (const candidate of candidates) {
      const inserted = await db.insert(outreachDeliveriesTable).values({
        campaignId: campaign.id,
        customerId: candidate.customerId,
        vehicleId: candidate.vehicleId,
        sourceType: candidate.sourceType,
        sourceId: candidate.sourceId,
        eventKey: candidate.eventKey,
        channel: campaign.channel,
        status: "scheduled",
        scheduledAt: candidate.scheduledAt,
        subjectSnapshot: candidate.subject,
        bodySnapshot: candidate.body,
      }).onConflictDoNothing({ target: outreachDeliveriesTable.eventKey }).returning({
        id: outreachDeliveriesTable.id,
      });
      if (inserted.length) {
        reconciled += 1;
        continue;
      }
      await db.update(outreachDeliveriesTable).set({
        customerId: candidate.customerId,
        vehicleId: candidate.vehicleId,
        scheduledAt: candidate.scheduledAt,
        subjectSnapshot: candidate.subject,
        bodySnapshot: candidate.body,
        updatedAt: now,
      }).where(and(
        eq(outreachDeliveriesTable.eventKey, candidate.eventKey),
        eq(outreachDeliveriesTable.status, "scheduled"),
        eq(outreachDeliveriesTable.attemptCount, 0),
      ));
    }

    const pending = await db.select({
      id: outreachDeliveriesTable.id,
      eventKey: outreachDeliveriesTable.eventKey,
    }).from(outreachDeliveriesTable).where(and(
      eq(outreachDeliveriesTable.campaignId, campaign.id),
      inArray(outreachDeliveriesTable.status, ["scheduled", "failed"]),
    ));
    const obsoleteIds = pending.filter((row) => !candidateKeys.has(row.eventKey)).map((row) => row.id);
    if (obsoleteIds.length) {
      await db.update(outreachDeliveriesTable).set({
        status: "cancelled",
        suppressionReason: "source_no_longer_active",
        leaseExpiresAt: null,
        updatedAt: now,
      }).where(inArray(outreachDeliveriesTable.id, obsoleteIds));
    }
  }
  return reconciled;
}

async function claimDueDeliveries(limit: number, now: Date): Promise<Delivery[]> {
  return db.transaction(async (tx) => {
    const due = await tx.select({ id: outreachDeliveriesTable.id })
      .from(outreachDeliveriesTable)
      .where(and(
        or(
          and(
            eq(outreachDeliveriesTable.status, "scheduled"),
            lte(outreachDeliveriesTable.scheduledAt, now),
          ),
          and(
            eq(outreachDeliveriesTable.status, "failed"),
            lt(outreachDeliveriesTable.attemptCount, MAX_ATTEMPTS),
            isNotNull(outreachDeliveriesTable.nextAttemptAt),
            lte(outreachDeliveriesTable.nextAttemptAt, now),
          ),
        ),
        sql`NOT EXISTS (
        SELECT 1 FROM outreach_deliveries active_delivery
        WHERE active_delivery.customer_id = ${outreachDeliveriesTable.customerId}
          AND active_delivery.status = 'sending'
        )`,
        sql`EXISTS (
          SELECT 1 FROM outreach_campaigns active_campaign
          WHERE active_campaign.id = ${outreachDeliveriesTable.campaignId}
            AND active_campaign.status = 'active'
            AND active_campaign.approved_at IS NOT NULL
        )`,
      ))
      .orderBy(outreachDeliveriesTable.scheduledAt)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (!due.length) return [];
    return tx.update(outreachDeliveriesTable).set({
      status: "sending",
      attemptCount: sql`${outreachDeliveriesTable.attemptCount} + 1`,
      firstAttemptAt: sql`COALESCE(${outreachDeliveriesTable.firstAttemptAt}, ${now})`,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
      nextAttemptAt: null,
      updatedAt: now,
    }).where(inArray(outreachDeliveriesTable.id, due.map((row) => row.id))).returning();
  });
}

async function processDelivery(delivery: Delivery): Promise<"sent" | "failed" | "suppressed" | "unknown" | "rescheduled"> {
  try {
    const [campaign] = await db.select().from(outreachCampaignsTable)
      .where(eq(outreachCampaignsTable.id, delivery.campaignId));
    if (campaign?.status === "paused") {
      await db.update(outreachDeliveriesTable).set({
        status: "scheduled",
        leaseExpiresAt: null,
        nextAttemptAt: null,
        updatedAt: new Date(),
      }).where(and(
        eq(outreachDeliveriesTable.id, delivery.id),
        eq(outreachDeliveriesTable.status, "sending"),
      ));
      return "rescheduled";
    }
    if (!campaign || campaign.status !== "active" || !campaign.approvedAt) {
      await finishDelivery(delivery.id, "cancelled", "campaign_paused_or_unapproved");
      return "suppressed";
    }
    if (!await isSourceStillActive(delivery.sourceType, delivery.sourceId)) {
      await finishDelivery(delivery.id, "cancelled", "source_no_longer_active");
      return "suppressed";
    }
    const [customer] = await db.select().from(customersTable)
      .where(eq(customersTable.id, delivery.customerId));
    if (!customer) {
      await finishDelivery(delivery.id, "suppressed", "customer_missing");
      return "suppressed";
    }
    const candidate: OutreachCandidate = {
      eventKey: delivery.eventKey,
      campaignId: delivery.campaignId,
      sourceType: delivery.sourceType as OutreachCandidate["sourceType"],
      sourceId: delivery.sourceId,
      customerId: customer.id,
      customerName: `${customer.firstName} ${customer.lastName}`.trim(),
      vehicleId: delivery.vehicleId,
      vehicleInfo: null,
      email: customer.email,
      phone: customer.phone,
      smsMarketingConsent: customer.smsMarketingConsent,
      smsOptOut: customer.smsOptOut,
      emailMarketingConsent: customer.emailMarketingConsent,
      emailMarketingOptOut: customer.emailMarketingOptOut,
      timeZone: customer.timeZone || campaign.timeZone,
      scheduledAt: delivery.scheduledAt,
      subject: delivery.subjectSnapshot,
      body: delivery.bodySnapshot,
    };
    const suppression = await getCandidateSuppressionReason(candidate, delivery.channel as "sms" | "email");
    if (suppression) {
      await finishDelivery(delivery.id, "suppressed", suppression);
      return "suppressed";
    }

    if (delivery.channel === "sms") {
      const sent = await outreachProviders.sendSms({
        customerId: customer.id,
        body: delivery.bodySnapshot,
        outreachDeliveryId: delivery.id,
      });
      if (sent.ok) {
        await recordSent(delivery.id, sent.twilioSid ?? null);
        return "sent";
      }
      if (sent.reason === "unknown") {
        await finishDelivery(delivery.id, "unknown", sent.error || "Twilio send result is unknown");
        return "unknown";
      }
      if (sent.reason === "opted_out" || sent.reason === "no_phone") {
        await finishDelivery(delivery.id, "suppressed", sent.reason);
        return "suppressed";
      }
      if (sent.httpStatus === 429 && delivery.attemptCount < MAX_ATTEMPTS) {
        await scheduleRetry(delivery.id, 60, sent.error || "Twilio rate limit");
        return "rescheduled";
      }
      await finishDelivery(delivery.id, "failed", sent.error || "Twilio send failed");
      return "failed";
    }

    const baseUrl = process.env.PUBLIC_BASE_URL?.trim();
    if (!baseUrl || !delivery.subjectSnapshot) {
      await finishDelivery(delivery.id, "failed", !baseUrl ? "PUBLIC_BASE_URL is not configured" : "Email subject is missing");
      return "failed";
    }
    const unsubscribeToken = createUnsubscribeToken(customer.id);
    const unsubscribeUrl = `${baseUrl.replace(/\/$/, "")}/api/outreach/unsubscribe/${unsubscribeToken}`;
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6">${escapeOutreachHtml(delivery.bodySnapshot).replace(/\r?\n/g, "<br>")}<hr><p style="font-size:12px;color:#666">915motors · <a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe from marketing emails</a></p></div>`;
    const result = await outreachProviders.sendEmail({
      toEmail: customer.email!,
      subject: delivery.subjectSnapshot,
      html,
      idempotencyKey: delivery.eventKey,
    });
    if (result.outcome === "sent") {
      await recordSent(delivery.id, result.id ?? null);
      return "sent";
    }
    if (result.outcome === "unknown") {
      await finishDelivery(delivery.id, "unknown", result.error || "Email send result is unknown");
      return "unknown";
    }
    if (result.httpStatus === 429 && delivery.attemptCount < MAX_ATTEMPTS &&
        delivery.firstAttemptAt && Date.now() - delivery.firstAttemptAt.getTime() < RESEND_IDEMPOTENCY_WINDOW_MS) {
      await scheduleRetry(delivery.id, result.retryAfterSeconds || 60, result.error || "Email provider rate limit");
      return "rescheduled";
    }
    await finishDelivery(delivery.id, "failed", result.error || "Email send failed");
    return "failed";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected delivery error";
    await finishDelivery(delivery.id, "unknown", message);
    logger.error({ deliveryId: delivery.id, error: message }, "Outreach delivery outcome could not be confirmed");
    return "unknown";
  }
}

async function getCandidateSuppressionReason(
  candidate: OutreachCandidate,
  channel: string,
  frequency?: { sentInLast7Days: number; sentInLast30Days: number },
): Promise<string | null> {
  const eligibility = getOutreachEligibility(candidate, channel as "sms" | "email");
  if (!eligibility.eligible) return eligibility.reason || "not_eligible";
  if (channel === "sms" && !normalizePhone(candidate.phone)) return "phone_invalid";
  if (channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate.email || "")) return "email_invalid";
  const frequencyCounts = frequency || (await getFrequencyCounts([candidate.customerId], new Date())).get(candidate.customerId);
  return frequencyCounts
    ? getFrequencySuppressionReason(frequencyCounts.sentInLast7Days, frequencyCounts.sentInLast30Days)
    : null;
}

async function getFrequencyCounts(customerIds: number[], now: Date) {
  if (!customerIds.length) return new Map<number, { sentInLast7Days: number; sentInLast30Days: number }>();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  const rows = await db.select({
    customerId: outreachDeliveriesTable.customerId,
    sentInLast7Days: sql<number>`count(*) FILTER (WHERE coalesce(${outreachDeliveriesTable.sentAt}, ${outreachDeliveriesTable.firstAttemptAt}) >= ${weekAgo})`,
    sentInLast30Days: sql<number>`count(*) FILTER (WHERE coalesce(${outreachDeliveriesTable.sentAt}, ${outreachDeliveriesTable.firstAttemptAt}) >= ${monthAgo})`,
  }).from(outreachDeliveriesTable).where(and(
    inArray(outreachDeliveriesTable.customerId, customerIds),
    inArray(outreachDeliveriesTable.status, [...ALLOWED_DELIVERY_STATES]),
    gte(sql`coalesce(${outreachDeliveriesTable.sentAt}, ${outreachDeliveriesTable.firstAttemptAt})`, monthAgo),
  )).groupBy(outreachDeliveriesTable.customerId);
  return new Map(rows.map((row) => [row.customerId, {
    sentInLast7Days: Number(row.sentInLast7Days),
    sentInLast30Days: Number(row.sentInLast30Days),
  }]));
}

async function isSourceStillActive(sourceType: string, sourceId: number): Promise<boolean> {
  if (sourceType === "service_due") {
    const [row] = await db.select({ id: remindersTable.id }).from(remindersTable).where(and(
      eq(remindersTable.id, sourceId),
      eq(remindersTable.sent, false),
    ));
    return !!row;
  }
  if (sourceType === "appointment") {
    const [row] = await db.select({ id: appointmentsTable.id }).from(appointmentsTable).where(and(
      eq(appointmentsTable.id, sourceId),
      inArray(appointmentsTable.status, ["scheduled", "confirmed"]),
      gt(appointmentsTable.scheduledAt, new Date()),
    ));
    return !!row;
  }
  const [row] = await db.select({ id: declinedWorkRecommendationsTable.id }).from(declinedWorkRecommendationsTable).where(and(
    eq(declinedWorkRecommendationsTable.id, sourceId),
    inArray(declinedWorkRecommendationsTable.status, ["open", "deferred"]),
    isNotNull(declinedWorkRecommendationsTable.nextFollowUpAt),
  ));
  return !!row;
}

async function recordSent(deliveryId: number, providerMessageId: string | null): Promise<void> {
  const now = new Date();
  await db.update(outreachDeliveriesTable).set({
    status: "sent",
    providerMessageId,
    sentAt: now,
    leaseExpiresAt: null,
    failureReason: null,
    updatedAt: now,
  }).where(and(
    eq(outreachDeliveriesTable.id, deliveryId),
    eq(outreachDeliveriesTable.status, "sending"),
  ));
}

async function finishDelivery(
  deliveryId: number,
  status: "cancelled" | "failed" | "suppressed" | "unknown",
  reason: string,
): Promise<void> {
  const now = new Date();
  await db.update(outreachDeliveriesTable).set({
    status,
    ...(status === "suppressed" || status === "cancelled"
      ? { suppressionReason: reason }
      : { failureReason: reason }),
    leaseExpiresAt: null,
    nextAttemptAt: null,
    updatedAt: now,
  }).where(eq(outreachDeliveriesTable.id, deliveryId));
}

async function scheduleRetry(deliveryId: number, seconds: number, reason: string): Promise<void> {
  const now = new Date();
  await db.update(outreachDeliveriesTable).set({
    status: "failed",
    failureReason: reason,
    nextAttemptAt: new Date(now.getTime() + Math.max(1, seconds) * 1000),
    leaseExpiresAt: null,
    updatedAt: now,
  }).where(eq(outreachDeliveriesTable.id, deliveryId));
}

export async function listWorkerStatus() {
  const [state] = await db.select().from(outreachWorkerStateTable)
    .where(eq(outreachWorkerStateTable.id, 1));
  return {
    configured: process.env.NODE_ENV === "production" && process.env.OUTREACH_WORKER_ENABLED !== "false",
    lastStartedAt: state?.lastStartedAt ?? null,
    lastCompletedAt: state?.lastCompletedAt ?? null,
  };
}

export function startOutreachWorker(): void {
  if (process.env.NODE_ENV !== "production" || process.env.OUTREACH_WORKER_ENABLED === "false") return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processOutreachWorker();
    } catch (error) {
      logger.error({ error: error instanceof Error ? error.message : "unknown" }, "Scheduled outreach tick failed");
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 20_000);
  setInterval(() => void tick(), 5 * 60_000).unref();
  logger.info("Scheduled outreach worker enabled; it runs every five minutes");
}
