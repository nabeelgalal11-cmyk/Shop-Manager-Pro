import { Router, type Request, type Response } from "express";
import twilio from "twilio";
import { db, messagesTable, customersTable, outreachDeliveriesTable } from "@workspace/db";
import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import {
  applyOptOutKeyword,
  findCustomerByPhone,
  getTwilioSettings,
  sendSms,
} from "../lib/sms.js";
import { logger } from "../lib/logger.js";

const router: Router = Router();

/**
 * Verify Twilio's X-Twilio-Signature header. Fails CLOSED — these endpoints
 * are mounted before requireAuth, so an unverified request must never be
 * allowed to mutate state (insert messages, opt customers in/out, etc.).
 */
async function verifyTwilioSignature(req: Request, res: Response): Promise<boolean> {
  const settings = await getTwilioSettings();
  if (!settings.authToken) {
    logger.warn("Twilio webhook received but auth token not configured; rejecting");
    res.status(503).send("Twilio not configured");
    return false;
  }
  const sig = req.header("X-Twilio-Signature") || "";
  // Twilio computes the signature from the full URL it called. Behind the
  // Replit/Render proxy the inbound req.protocol/host can be wrong, so prefer
  // PUBLIC_BASE_URL when available.
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, "")
    || `${req.protocol}://${req.get("host")}`;
  const url = `${base}${req.originalUrl}`;
  const valid = twilio.validateRequest(settings.authToken, sig, url, req.body || {});
  if (!valid) {
    logger.warn({ url }, "Twilio signature verification failed");
    res.status(403).send("Invalid signature");
    return false;
  }
  return true;
}

/** Inbound SMS webhook (Twilio configures this as the Messaging URL). */
router.post("/inbound", async (req, res) => {
  if (!(await verifyTwilioSignature(req, res))) return;

  const from = String(req.body?.From || "");
  const to = String(req.body?.To || "");
  const body = String(req.body?.Body || "");
  const sid = String(req.body?.MessageSid || "");
  if (!from || !body) return res.status(200).type("text/xml").send("<Response/>");

  const matched = await findCustomerByPhone(from);

  if (!matched) {
    // Park the message under a synthetic record-keeping row? For v1 we just
    // log and acknowledge — shop can add the customer later.
    logger.warn({ from, body }, "Inbound SMS from unknown number");
    return res.status(200).type("text/xml").send("<Response/>");
  }

  // Link only to the most recent outbound in the last 30 days. If that message
  // was unrelated to an older campaign, keep campaign attribution unknown.
  const recentOutboundCutoff = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  const [lastOutbound] = await db
    .select({
      repairOrderId: messagesTable.repairOrderId,
      estimateId: messagesTable.estimateId,
      invoiceId: messagesTable.invoiceId,
      outreachDeliveryId: messagesTable.outreachDeliveryId,
    })
    .from(messagesTable)
    .where(
      and(
        eq(messagesTable.customerId, matched.id),
        eq(messagesTable.direction, "outbound"),
        gte(messagesTable.createdAt, recentOutboundCutoff),
      ),
    )
    .orderBy(desc(messagesTable.createdAt))
    .limit(1);

  const [inboundMessage] = await db.insert(messagesTable).values({
    customerId: matched.id,
    direction: "inbound",
    channel: "sms",
    fromNumber: from,
    toNumber: to,
    body,
    status: "received",
    twilioSid: sid || null,
    repairOrderId: lastOutbound?.repairOrderId ?? null,
    estimateId: lastOutbound?.estimateId ?? null,
    invoiceId: lastOutbound?.invoiceId ?? null,
    outreachDeliveryId: lastOutbound?.outreachDeliveryId ?? null,
  }).returning();

  if (lastOutbound?.outreachDeliveryId) {
    await db.update(outreachDeliveriesTable)
      .set({
        attributionStatus: "response",
        responseAt: new Date(),
        responseMessageId: inboundMessage.id,
        updatedAt: new Date(),
      })
      .where(eq(outreachDeliveriesTable.id, lastOutbound.outreachDeliveryId));
  }

  // Honor STOP / START in the same lambda so the next outbound is gated.
  const action = await applyOptOutKeyword(matched.id, body);
  if (action === "opt_out") {
    // Confirmation back to the customer (transactional, bypasses opt-out flag
    // so it actually goes out).
    await sendSms({
      customerId: matched.id,
      body: "You have been unsubscribed and will no longer receive texts. Reply START to resubscribe.",
      bypassOptOut: true,
    }).catch((err) => logger.error({ err }, "STOP confirm send failed"));
  } else if (action === "opt_in") {
    await sendSms({
      customerId: matched.id,
      body: "You're resubscribed and will receive texts again. Reply STOP to unsubscribe.",
      bypassOptOut: true,
    }).catch((err) => logger.error({ err }, "START confirm send failed"));
  }

  // Empty TwiML — we send our own auto-reply via the API path so it gets
  // recorded as an outbound message in the thread (don't double-respond
  // here with TwiML <Message>).
  res.status(200).type("text/xml").send("<Response/>");
});

/** Status callback — Twilio posts delivery state transitions back. */
router.post("/status", async (req, res) => {
  if (!(await verifyTwilioSignature(req, res))) return;

  const sid = String(req.body?.MessageSid || "");
  const status = String(req.body?.MessageStatus || "");
  const errCode = req.body?.ErrorCode ? String(req.body.ErrorCode) : null;
  const errMsg = req.body?.ErrorMessage ? String(req.body.ErrorMessage) : null;
  if (!sid || !status) return res.status(200).end();

  const update: Record<string, unknown> = {
    status: sql`CASE
      WHEN ${messagesTable.status} IN ('delivered', 'failed', 'undelivered')
        AND ${status} IN ('queued', 'sent')
      THEN ${messagesTable.status}
      ELSE ${status}
    END`,
    updatedAt: new Date(),
  };
  if (status === "failed" || status === "undelivered") {
    update.failureReason = errMsg || (errCode ? `Twilio error ${errCode}` : "Delivery failed");
  }
  const callbackMessageId = Number(req.query.messageId);
  const [storedMessage] = await db.select({
    id: messagesTable.id,
    outreachDeliveryId: messagesTable.outreachDeliveryId,
  }).from(messagesTable).where(
    callbackMessageId > 0
      ? or(eq(messagesTable.twilioSid, sid), eq(messagesTable.id, callbackMessageId))
      : eq(messagesTable.twilioSid, sid),
  ).limit(1);
  if (storedMessage) {
    await db.update(messagesTable).set({
      ...update,
      twilioSid: sid,
    }).where(eq(messagesTable.id, storedMessage.id));
  } else {
    await db.update(messagesTable).set({ ...update, twilioSid: sid }).where(eq(messagesTable.twilioSid, sid));
  }

  const callbackDeliveryId = Number(req.query.deliveryId) || storedMessage?.outreachDeliveryId;
  if (callbackDeliveryId) {
    const deliveryStatus =
      status === "delivered" ? "delivered" :
      status === "failed" || status === "undelivered" ? "failed" :
      status === "sent" ? "sent" :
      null;
    if (deliveryStatus) {
      await db.update(outreachDeliveriesTable).set({
        status: sql`CASE
          WHEN ${outreachDeliveriesTable.status} IN ('delivered', 'failed')
            AND ${deliveryStatus} = 'sent'
          THEN ${outreachDeliveriesTable.status}
          ELSE ${deliveryStatus}
        END`,
        ...(sid ? { providerMessageId: sid } : {}),
        ...(deliveryStatus === "sent" ? { sentAt: sql`COALESCE(${outreachDeliveriesTable.sentAt}, ${new Date()})` } : {}),
        ...(deliveryStatus === "delivered" ? { deliveredAt: new Date() } : {}),
        ...(deliveryStatus === "failed" ? { failureReason: errMsg || (errCode ? `Twilio error ${errCode}` : "SMS delivery failed") } : {}),
        updatedAt: new Date(),
      }).where(eq(outreachDeliveriesTable.id, callbackDeliveryId));
    }
  }
  res.status(200).end();
});

export default router;
