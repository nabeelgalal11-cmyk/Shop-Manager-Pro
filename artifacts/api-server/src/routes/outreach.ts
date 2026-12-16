import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  customersTable,
  db,
  outreachCampaignsTable,
  outreachDeliveriesTable,
} from "@workspace/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { requirePermission, getUser } from "../lib/auth.js";
import { isValidTimeZone } from "../lib/outreach-policy.js";
import { listWorkerStatus, previewOutreachCampaign, processOutreachWorker } from "../lib/outreach-worker.js";
import { verifyUnsubscribeToken } from "../lib/outreach-tokens.js";

const router: Router = Router();
export const outreachPublicRouter: Router = Router();

router.use(requirePermission("outreach", "view"));

router.get("/campaigns", async (_req, res) => {
  const campaigns = await db.select().from(outreachCampaignsTable)
    .orderBy(desc(outreachCampaignsTable.updatedAt))
    .limit(100);
  res.json(campaigns);
});

router.post("/campaigns", requirePermission("outreach", "create"), async (req, res) => {
  const input = validateCampaignInput(req.body);
  if (!input.ok) return res.status(400).json({ error: input.error });
  const user = getUser(req);
  const [campaign] = await db.insert(outreachCampaignsTable).values({
    ...input.data,
    createdById: user?.id ?? null,
    status: "draft",
  }).returning();
  res.status(201).json(campaign);
});

router.get("/campaigns/:id", async (req, res) => {
  const [campaign] = await db.select().from(outreachCampaignsTable)
    .where(eq(outreachCampaignsTable.id, Number(req.params.id)));
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  res.json(campaign);
});

router.patch("/campaigns/:id", requirePermission("outreach", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const [current] = await db.select().from(outreachCampaignsTable)
    .where(eq(outreachCampaignsTable.id, id));
  if (!current) return res.status(404).json({ error: "Campaign not found" });
  const body = req.body || {};
  if (body.status !== undefined) {
    if (Object.keys(body).some((key) => key !== "status")) {
      return res.status(400).json({ error: "Change campaign status separately from campaign details" });
    }
    if (!["active", "paused", "cancelled"].includes(body.status)) {
      return res.status(400).json({ error: "Status must be active, paused, or cancelled" });
    }
    if (current.status === "cancelled" && body.status !== "cancelled") {
      return res.status(409).json({ error: "Cancelled campaigns cannot be reactivated" });
    }
    if (body.status === "active" && !current.approvedAt) {
      return res.status(409).json({ error: "Approve this campaign before activating it" });
    }
    const [updated] = await db.update(outreachCampaignsTable).set({
      status: body.status,
      updatedAt: new Date(),
    }).where(eq(outreachCampaignsTable.id, id)).returning();
    if (body.status === "cancelled") {
      await db.update(outreachDeliveriesTable).set({
        status: "cancelled",
        suppressionReason: "campaign_cancelled",
        updatedAt: new Date(),
      }).where(and(
        eq(outreachDeliveriesTable.campaignId, id),
        inArray(outreachDeliveriesTable.status, ["scheduled", "failed", "sending"]),
      ));
    }
    return res.json(updated);
  }
  if (current.status !== "draft") {
    return res.status(409).json({ error: "Only draft campaign details can be edited" });
  }
  const merged = { ...current, ...body };
  const input = validateCampaignInput(merged);
  if (!input.ok) return res.status(400).json({ error: input.error });
  const [updated] = await db.update(outreachCampaignsTable).set({
    ...input.data,
    updatedAt: new Date(),
  }).where(eq(outreachCampaignsTable.id, id)).returning();
  res.json(updated);
});

router.post("/campaigns/:id/preview", async (req, res) => {
  const [campaign] = await db.select().from(outreachCampaignsTable)
    .where(eq(outreachCampaignsTable.id, Number(req.params.id)));
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  try {
    res.json(await previewOutreachCampaign(campaign));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not preview this campaign" });
  }
});

router.post("/campaigns/:id/approve", requirePermission("outreach", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const [campaign] = await db.select().from(outreachCampaignsTable)
    .where(eq(outreachCampaignsTable.id, id));
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  if (campaign.status !== "draft") return res.status(409).json({ error: "Only a draft campaign can be approved" });
  if (campaign.channel === "email" && !getUnsubscribeSigningSecretAvailable()) {
    return res.status(503).json({ error: "Email unsubscribe signing is not configured" });
  }
  try {
    const preview = await previewOutreachCampaign(campaign);
    if (preview.eligible === 0) {
      return res.status(409).json({ error: "No eligible customers. Review consent, source records, and contact details first." });
    }
    const user = getUser(req);
    const [updated] = await db.update(outreachCampaignsTable).set({
      status: "active",
      approvedById: user?.id ?? null,
      approvedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(outreachCampaignsTable.id, id),
      eq(outreachCampaignsTable.status, "draft"),
    )).returning();
    if (!updated) return res.status(409).json({ error: "Campaign changed while approval was in progress" });
    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not approve this campaign" });
  }
});

router.get("/campaigns/:id/deliveries", async (req, res) => {
  const id = Number(req.params.id);
  const [campaign] = await db.select({ id: outreachCampaignsTable.id })
    .from(outreachCampaignsTable).where(eq(outreachCampaignsTable.id, id));
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  const data = await db.select({
    id: outreachDeliveriesTable.id,
    campaignId: outreachDeliveriesTable.campaignId,
    campaignName: outreachCampaignsTable.name,
    customerId: outreachDeliveriesTable.customerId,
    customerName: sql<string>`concat(${customersTable.firstName}, ' ', ${customersTable.lastName})`,
    vehicleId: outreachDeliveriesTable.vehicleId,
    sourceType: outreachDeliveriesTable.sourceType,
    sourceId: outreachDeliveriesTable.sourceId,
    channel: outreachDeliveriesTable.channel,
    status: outreachDeliveriesTable.status,
    scheduledAt: outreachDeliveriesTable.scheduledAt,
    sentAt: outreachDeliveriesTable.sentAt,
    deliveredAt: outreachDeliveriesTable.deliveredAt,
    failureReason: outreachDeliveriesTable.failureReason,
    suppressionReason: outreachDeliveriesTable.suppressionReason,
    attributionStatus: outreachDeliveriesTable.attributionStatus,
    responseAt: outreachDeliveriesTable.responseAt,
    createdAt: outreachDeliveriesTable.createdAt,
  }).from(outreachDeliveriesTable)
    .innerJoin(outreachCampaignsTable, eq(outreachCampaignsTable.id, outreachDeliveriesTable.campaignId))
    .innerJoin(customersTable, eq(customersTable.id, outreachDeliveriesTable.customerId))
    .where(eq(outreachDeliveriesTable.campaignId, id))
    .orderBy(desc(outreachDeliveriesTable.createdAt))
    .limit(100);
  const [totalRow] = await db.select({ count: sql<number>`count(*)` })
    .from(outreachDeliveriesTable)
    .where(eq(outreachDeliveriesTable.campaignId, id));
  res.json({ data, total: Number(totalRow.count), page: 1, limit: 100 });
});

router.get("/customers/:customerId/deliveries", async (req, res) => {
  const customerId = Number(req.params.customerId);
  const data = await db.select({
    id: outreachDeliveriesTable.id,
    campaignId: outreachDeliveriesTable.campaignId,
    campaignName: outreachCampaignsTable.name,
    customerId: outreachDeliveriesTable.customerId,
    customerName: sql<string>`concat(${customersTable.firstName}, ' ', ${customersTable.lastName})`,
    vehicleId: outreachDeliveriesTable.vehicleId,
    sourceType: outreachDeliveriesTable.sourceType,
    sourceId: outreachDeliveriesTable.sourceId,
    channel: outreachDeliveriesTable.channel,
    status: outreachDeliveriesTable.status,
    scheduledAt: outreachDeliveriesTable.scheduledAt,
    sentAt: outreachDeliveriesTable.sentAt,
    deliveredAt: outreachDeliveriesTable.deliveredAt,
    failureReason: outreachDeliveriesTable.failureReason,
    suppressionReason: outreachDeliveriesTable.suppressionReason,
    attributionStatus: outreachDeliveriesTable.attributionStatus,
    responseAt: outreachDeliveriesTable.responseAt,
    createdAt: outreachDeliveriesTable.createdAt,
  }).from(outreachDeliveriesTable)
    .innerJoin(outreachCampaignsTable, eq(outreachCampaignsTable.id, outreachDeliveriesTable.campaignId))
    .innerJoin(customersTable, eq(customersTable.id, outreachDeliveriesTable.customerId))
    .where(eq(outreachDeliveriesTable.customerId, customerId))
    .orderBy(desc(outreachDeliveriesTable.createdAt))
    .limit(100);
  res.json(data);
});

router.get("/status", async (_req, res) => {
  res.json(await listWorkerStatus());
});

outreachPublicRouter.get("/unsubscribe/:token", (req, res) => {
  const customerId = verifyUnsubscribeToken(String(req.params.token || ""));
  if (!customerId) return res.status(404).type("text/plain").send("This unsubscribe link is invalid or expired.");
  const action = `/api/outreach/unsubscribe/${encodeURIComponent(String(req.params.token))}`;
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'");
  res.type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email preferences</title><body style="font-family:Arial,sans-serif;max-width:560px;margin:64px auto;padding:24px;color:#17212b"><h1>Email preferences</h1><p>Confirm that you want to stop marketing emails from 915motors.</p><form method="post" action="${action}"><button style="padding:12px 18px;border:0;border-radius:8px;background:#123248;color:white;font-size:16px">Unsubscribe</button></form></body></html>`);
});

outreachPublicRouter.post("/unsubscribe/:token", async (req, res) => {
  const customerId = verifyUnsubscribeToken(String(req.params.token || ""));
  if (!customerId) return res.status(404).json({ error: "This unsubscribe link is invalid or expired" });
  const now = new Date();
  await db.update(customersTable).set({
    emailMarketingConsent: false,
    emailMarketingOptOut: true,
    emailMarketingOptOutAt: now,
    updatedAt: now,
  }).where(eq(customersTable.id, customerId));
  await db.update(outreachDeliveriesTable).set({
    status: "cancelled",
    suppressionReason: "email_opt_out",
    updatedAt: now,
  }).where(and(
    eq(outreachDeliveriesTable.customerId, customerId),
    eq(outreachDeliveriesTable.channel, "email"),
    inArray(outreachDeliveriesTable.status, ["scheduled", "failed", "sending"]),
  ));
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
  res.type("html").send("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Unsubscribed</title><body style=\"font-family:Arial,sans-serif;max-width:560px;margin:64px auto;padding:24px;color:#17212b\"><h1>You are unsubscribed</h1><p>915motors will no longer send you marketing emails.</p></body></html>");
});

outreachPublicRouter.post("/worker/process", async (req, res) => {
  const configured = process.env.OUTREACH_CRON_TOKEN;
  if (!configured) return res.status(503).json({ error: "External worker authorization is not configured" });
  const supplied = String(req.header("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!constantTimeTokenMatch(configured, supplied)) return res.status(401).json({ error: "Invalid worker authorization" });
  try {
    res.json(await processOutreachWorker());
  } catch {
    res.status(500).json({ error: "Outreach worker failed; check server logs and delivery outcomes" });
  }
});

export default router;

function validateCampaignInput(input: any): {
  ok: true;
  data: {
    name: string;
    triggerType: "service_due" | "appointment" | "declined_work";
    channel: "sms" | "email";
    offsetMinutes: number;
    timeZone: string;
    sendWindowStart: string;
    sendWindowEnd: string;
    subject: string | null;
    body: string;
  };
} | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Campaign details are required" };
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const triggerType = input.triggerType;
  const channel = input.channel;
  const offsetMinutes = input.offsetMinutes;
  const timeZone = typeof input.timeZone === "string" ? input.timeZone.trim() : "";
  const sendWindowStart = input.sendWindowStart;
  const sendWindowEnd = input.sendWindowEnd;
  const subject = input.subject == null ? null : String(input.subject).trim();
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!name || name.length > 120) return { ok: false, error: "Name must be between 1 and 120 characters" };
  if (!["service_due", "appointment", "declined_work"].includes(triggerType)) return { ok: false, error: "Choose a supported outreach trigger" };
  if (!["sms", "email"].includes(channel)) return { ok: false, error: "Choose SMS or email" };
  if (!Number.isInteger(offsetMinutes) || offsetMinutes < -43200 || offsetMinutes > 43200) return { ok: false, error: "Offset must be a whole number of minutes within 30 days" };
  if (!isValidTimeZone(timeZone)) return { ok: false, error: "Use a valid IANA time zone, such as America/New_York" };
  const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (!timePattern.test(sendWindowStart) || !timePattern.test(sendWindowEnd) || sendWindowStart >= sendWindowEnd) {
    return { ok: false, error: "Delivery window must be a valid same-day range such as 08:00 to 20:00" };
  }
  if (!body || body.length > 4000) return { ok: false, error: "Message body must be between 1 and 4,000 characters" };
  if (channel === "email" && (!subject || subject.length > 200)) return { ok: false, error: "Email subject must be between 1 and 200 characters" };
  return {
    ok: true,
    data: {
      name,
      triggerType,
      channel,
      offsetMinutes,
      timeZone,
      sendWindowStart,
      sendWindowEnd,
      subject,
      body,
    },
  };
}

function getUnsubscribeSigningSecretAvailable(): boolean {
  return Boolean(process.env.OUTREACH_UNSUBSCRIBE_SECRET || process.env.SESSION_SECRET);
}

function constantTimeTokenMatch(expected: string, supplied: string): boolean {
  const expectedBuffer = createHmac("sha256", "worker-token-check").update(expected).digest();
  const suppliedBuffer = createHmac("sha256", "worker-token-check").update(supplied).digest();
  return timingSafeEqual(expectedBuffer, suppliedBuffer);
}
