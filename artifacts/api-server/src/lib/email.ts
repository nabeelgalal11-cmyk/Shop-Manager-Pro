import { db, emailTemplatesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";
import nodemailer, { type Transporter } from "nodemailer";

const RESEND_API = "https://api.resend.com/emails";

let smtpTransporter: Transporter | null = null;
function getSmtpTransporter(): Transporter | null {
  if (smtpTransporter) return smtpTransporter;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  if (!host || !user || !pass) return null;
  const port = Number(process.env.SMTP_PORT || "465");
  smtpTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // true for 465 (SSL), false for 587 (STARTTLS)
    auth: { user, pass },
  });
  return smtpTransporter;
}

const cardWrap = (headerColor: string, headerTitle: string, body: string) => `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #333;">
  <div style="background: ${headerColor}; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
    <h1 style="margin: 0;">${headerTitle}</h1>
  </div>
  <div style="background: #fff; padding: 20px; border: 1px solid #e5e7eb; border-radius: 0 0 8px 8px;">
    ${body}
  </div>
</body>
</html>`;

const DEFAULT_TEMPLATES = [
  {
    key: "appointment_confirmed",
    name: "Appointment Confirmation",
    subject: "Your appointment is confirmed - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #333;">
  <div style="background: #f59e0b; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
    <h1 style="margin: 0;">Appointment Confirmed</h1>
  </div>
  <div style="background: #fff; padding: 20px; border: 1px solid #e5e7eb; border-radius: 0 0 8px 8px;">
    <p>Hi {{customerName}},</p>
    <p>Great news — your appointment with <strong>{{shopName}}</strong> has been confirmed.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Date & Time</td><td style="padding: 8px 0; font-weight: bold;">{{appointmentDateTime}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Service</td><td style="padding: 8px 0; font-weight: bold;">{{serviceType}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Vehicle</td><td style="padding: 8px 0; font-weight: bold;">{{vehicleInfo}}</td></tr>
    </table>
    <p>If you need to reschedule or have any questions, please reply to this email or call us.</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thank you for choosing {{shopName}}!
    </p>
  </div>
</body>
</html>`,
  },
  {
    key: "appointment_booking_created",
    name: "Online Appointment Booking",
    subject: "Appointment {{bookingStatus}} - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#2563eb", "Appointment Booking", `
      <p>Hi {{customerName}},</p>
      <p>Your appointment request with <strong>{{shopName}}</strong> has been received.</p>
      <table style="width:100%;margin:20px 0;border-collapse:collapse;">
        <tr><td style="padding:8px 0;color:#6b7280;">Status</td><td style="padding:8px 0;font-weight:bold;">{{bookingStatus}}</td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;">Service</td><td style="padding:8px 0;font-weight:bold;">{{serviceType}}</td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;">Date &amp; Time</td><td style="padding:8px 0;font-weight:bold;">{{appointmentDateTime}}</td></tr>
      </table>
      <p><a href="{{manageUrl}}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:bold;">View, cancel, or reschedule</a></p>
      <p style="font-size:12px;color:#6b7280;word-break:break-all;">If the button does not work, open: {{manageUrl}}</p>
      <p style="color:#6b7280;font-size:14px;margin-top:28px;border-top:1px solid #e5e7eb;padding-top:18px;">Please contact the shop if you have questions.</p>`),
  },
  {
    key: "appointment_booking_updated",
    name: "Online Appointment Update",
    subject: "Appointment update - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#2563eb", "Appointment Update", `
      <p>Hi {{customerName}},</p>
      <p>Your appointment with <strong>{{shopName}}</strong> has been updated.</p>
      <table style="width:100%;margin:20px 0;border-collapse:collapse;">
        <tr><td style="padding:8px 0;color:#6b7280;">Status</td><td style="padding:8px 0;font-weight:bold;">{{bookingStatus}}</td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;">Service</td><td style="padding:8px 0;font-weight:bold;">{{serviceType}}</td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;">Date &amp; Time</td><td style="padding:8px 0;font-weight:bold;">{{appointmentDateTime}}</td></tr>
      </table>
      <p><a href="{{manageUrl}}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:bold;">Manage appointment</a></p>
      <p style="font-size:12px;color:#6b7280;word-break:break-all;">{{manageUrl}}</p>`),
  },
  {
    key: "appointment_booking_cancelled",
    name: "Online Appointment Cancellation",
    subject: "Appointment cancelled - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#71717a", "Appointment Cancelled", `
      <p>Hi {{customerName}},</p>
      <p>Your appointment for <strong>{{serviceType}}</strong> on <strong>{{appointmentDateTime}}</strong> has been cancelled.</p>
      <p>Please contact {{shopName}} if you need help arranging another time.</p>`),
  },
  {
    key: "invoice_sent",
    name: "Invoice Sent",
    subject: "Invoice {{invoiceNumber}} from {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#2563eb", "Invoice Ready", `
    <p>Hi {{customerName}},</p>
    <p>Your invoice from <strong>{{shopName}}</strong> is ready.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Invoice #</td><td style="padding: 8px 0; font-weight: bold;">{{invoiceNumber}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Total</td><td style="padding: 8px 0; font-weight: bold;">{{total}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Balance Due</td><td style="padding: 8px 0; font-weight: bold;">{{balance}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Due Date</td><td style="padding: 8px 0; font-weight: bold;">{{dueDate}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Vehicle</td><td style="padding: 8px 0; font-weight: bold;">{{vehicleInfo}}</td></tr>
    </table>
    {{payLinkSection}}
    <p>Please reply to this email if you have any questions about the charges.</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thank you for choosing {{shopName}}!
    </p>`),
  },
  {
    key: "estimate_sent",
    name: "Estimate Sent",
    subject: "Estimate {{estimateNumber}} from {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#7c3aed", "Estimate Ready for Review", `
    <p>Hi {{customerName}},</p>
    <p>Your estimate from <strong>{{shopName}}</strong> is ready for your review.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Estimate #</td><td style="padding: 8px 0; font-weight: bold;">{{estimateNumber}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Total</td><td style="padding: 8px 0; font-weight: bold;">{{total}}</td></tr>
    </table>
    <p style="text-align:center;margin:28px 0;">
      <a href="{{estimateUrl}}" style="background:#7c3aed;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold;">Review & approve</a>
    </p>
    <p style="font-size:12px;color:#6b7280;word-break:break-all;">Or open this link: {{estimateUrl}}</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thank you for choosing {{shopName}}!
    </p>`),
  },
  {
    key: "inspection_sent",
    name: "Inspection Sent",
    subject: "Your vehicle inspection is ready - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#0d9488", "Vehicle Inspection Ready", `
    <p>Hi {{customerName}},</p>
    <p>We've completed a digital inspection of your <strong>{{vehicleInfo}}</strong> at <strong>{{shopName}}</strong>.</p>
    <p>Tap the button below to see condition photos and approve or decline any recommended work — right from your phone.</p>
    <p style="text-align:center;margin:28px 0;">
      <a href="{{inspectionUrl}}" style="background:#0d9488;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold;">View Inspection</a>
    </p>
    <p style="font-size:12px;color:#6b7280;word-break:break-all;">Or open this link: {{inspectionUrl}}</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thank you for choosing {{shopName}}!
    </p>`),
  },
  {
    key: "repair_order_completed",
    name: "Repair Order Completed",
    subject: "Your vehicle is ready for pickup - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#16a34a", "Your Vehicle Is Ready", `
    <p>Hi {{customerName}},</p>
    <p>Good news — work on your <strong>{{vehicleInfo}}</strong> is complete and your vehicle is ready for pickup.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Order #</td><td style="padding: 8px 0; font-weight: bold;">{{orderNumber}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Work Done</td><td style="padding: 8px 0; font-weight: bold;">{{diagnosis}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Mileage Out</td><td style="padding: 8px 0; font-weight: bold;">{{mileageOut}}</td></tr>
    </table>
    <p>Please give us a call or stop by during business hours to pick up your vehicle. An invoice will follow shortly if it hasn't already.</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thanks for trusting {{shopName}} with your vehicle.
    </p>`),
  },
  {
    key: "service_reminder",
    name: "Service Reminder",
    subject: "Time for your {{serviceType}} - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#f59e0b", "Service Reminder", `
    <p>Hi {{customerName}},</p>
    <p>This is a friendly reminder from <strong>{{shopName}}</strong> that your <strong>{{vehicleInfo}}</strong> is due for service.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Service</td><td style="padding: 8px 0; font-weight: bold;">{{serviceType}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Due Date</td><td style="padding: 8px 0; font-weight: bold;">{{dueDate}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Due Mileage</td><td style="padding: 8px 0; font-weight: bold;">{{dueMileage}}</td></tr>
    </table>
    <p>Reply to this email or give us a call to schedule your appointment.</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      {{shopName}}
    </p>`),
  },
  {
    key: "payment_received",
    name: "Payment Receipt",
    subject: "Payment received - {{shopName}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#0ea5e9", "Payment Received", `
    <p>Hi {{customerName}},</p>
    <p>We've received your payment — thank you!</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Invoice #</td><td style="padding: 8px 0; font-weight: bold;">{{invoiceNumber}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Amount Paid</td><td style="padding: 8px 0; font-weight: bold;">{{amount}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Method</td><td style="padding: 8px 0; font-weight: bold;">{{method}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Reference</td><td style="padding: 8px 0; font-weight: bold;">{{referenceNumber}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Remaining Balance</td><td style="padding: 8px 0; font-weight: bold;">{{balance}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Paid On</td><td style="padding: 8px 0; font-weight: bold;">{{paidAt}}</td></tr>
    </table>
    <p>Keep this email as your receipt.</p>
    <p style="color: #6b7280; font-size: 14px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
      Thank you for your business — {{shopName}}
    </p>`),
  },
  {
    key: "password_reset_request",
    name: "Password Reset Request",
    subject: "Password reset request for {{requesterUsername}}",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#b91c1c", "Password Reset Request", `
    <p>A user has requested a password reset. No password or reset link was generated.</p>
    <table style="width: 100%; margin: 20px 0; border-collapse: collapse;">
      <tr><td style="padding: 8px 0; color: #6b7280;">Username</td><td style="padding: 8px 0; font-weight: bold;">{{requesterUsername}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Name</td><td style="padding: 8px 0; font-weight: bold;">{{requesterName}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Email</td><td style="padding: 8px 0; font-weight: bold;">{{requesterEmail}}</td></tr>
      <tr><td style="padding: 8px 0; color: #6b7280;">Requested at</td><td style="padding: 8px 0; font-weight: bold;">{{requestedAt}}</td></tr>
    </table>
    <p>Use the authenticated Users page to manually set a new password for this user. Do not send passwords by email.</p>`),
  },
  {
    key: "password_reset_self_service",
    name: "Password Reset Self-Service",
    subject: "Reset your 915motors password",
    fromName: "915motors",
    fromEmail: process.env.SMTP_USER || "onboarding@resend.dev",
    enabled: "true",
    bodyHtml: cardWrap("#2563eb", "Reset Your Password", `
    <p>Hi {{requesterName}},</p>
    <p>Use the secure link below to choose a new password for your 915motors account.</p>
    <p style="text-align:center;margin:28px 0;">
      <a href="{{resetUrl}}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold;">Reset password</a>
    </p>
    <p style="font-size:12px;color:#6b7280;word-break:break-all;">Or open this link: {{resetUrl}}</p>
    <p>This link expires in {{expiresIn}} and can only be used once. Never share this link with anyone.</p>`),
  },
];

export async function seedEmailTemplates() {
  // Rename upgrade: update every stored template that still has the old
  // default name. Staff-customized names are left untouched.
  const renamedTemplates = await db
    .update(emailTemplatesTable)
    .set({ fromName: "915motors" })
    .where(eq(emailTemplatesTable.fromName, "ShopOS"))
    .returning({ key: emailTemplatesTable.key });
  for (const { key } of renamedTemplates) {
    logger.info({ key }, "Upgraded fromName from ShopOS to 915motors");
  }

  for (const tpl of DEFAULT_TEMPLATES) {
    const [existing] = await db.select().from(emailTemplatesTable).where(eq(emailTemplatesTable.key, tpl.key));
    if (!existing) {
      await db.insert(emailTemplatesTable).values(tpl);
      logger.info({ key: tpl.key }, "Seeded email template");
    } else if (
      tpl.key === "invoice_sent" &&
      !existing.bodyHtml.includes("{{payLinkSection}}") &&
      existing.bodyHtml.includes("</table>")
    ) {
      const upgraded = existing.bodyHtml.replace("</table>", "</table>\n    {{payLinkSection}}");
      await db.update(emailTemplatesTable).set({ bodyHtml: upgraded }).where(eq(emailTemplatesTable.key, tpl.key));
      logger.info({ key: tpl.key }, "Upgraded invoice_sent template with pay link section");
    } else if (tpl.key === "estimate_sent" && !existing.bodyHtml.includes("{{estimateUrl}}")) {
      // Replace stored body with the latest version so the public approval
      // link is included for shops that already have the older template.
      await db.update(emailTemplatesTable).set({ bodyHtml: tpl.bodyHtml }).where(eq(emailTemplatesTable.key, tpl.key));
      logger.info({ key: tpl.key }, "Upgraded estimate_sent template with approval link");
    }
  }
}

export interface AppointmentEmailVars {
  customerName: string;
  customerEmail: string;
  shopName: string;
  appointmentDateTime: string;
  serviceType: string;
  vehicleInfo: string;
  notes: string;
}

/** Escape values used in HTML email templates. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

function render(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
}

export async function sendTemplatedEmail(
  templateKey: string,
  toEmail: string,
  vars: Record<string, string>,
): Promise<{ ok: boolean; error?: string; id?: string; provider?: string }> {
  const [tpl] = await db.select().from(emailTemplatesTable).where(eq(emailTemplatesTable.key, templateKey));
  if (!tpl) return { ok: false, error: `Template ${templateKey} not found` };
  if (tpl.enabled !== "true") return { ok: false, error: "Template disabled" };

  const subject = render(tpl.subject, vars);
  const html = render(tpl.bodyHtml, vars);
  const fromName = tpl.fromName || "915motors";
  // Allow production to override an older persisted template sender. Existing
  // templates may still contain onboarding@resend.dev from Resend test mode.
  const fromEmailRaw =
    process.env.RESEND_FROM_EMAIL?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    process.env.SMTP_USER?.trim() ||
    tpl.fromEmail ||
    "onboarding@resend.dev";
  const from = `${fromName} <${fromEmailRaw}>`;

  // Prefer Resend when configured (better Gmail deliverability than shared-host SMTP)
  const apiKey = process.env.RESEND_API_KEY;
  let resendError: string | undefined;
  if (apiKey) {
    try {
      const resp = await fetch(RESEND_API, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from, to: [toEmail], subject, html, reply_to: fromEmailRaw }),
      });
      const data = (await resp.json()) as { id?: string; message?: string; name?: string };
      if (resp.ok) {
        logger.info({ id: data.id, to: toEmail, template: templateKey, provider: "resend" }, "Email sent");
        return { ok: true, id: data.id, provider: "resend" };
      }
      resendError = data.message || `HTTP ${resp.status}`;
      logger.error({ status: resp.status, data }, "Resend API error; will try SMTP fallback if available");
    } catch (err: any) {
      resendError = err?.message || "Send failed";
      logger.error({ err }, "Resend send threw; will try SMTP fallback if available");
    }
  }

  // Fallback to SMTP (HostGator etc.) when Resend not configured OR Resend just failed
  const transporter = getSmtpTransporter();
  if (transporter) {
    try {
      const info = await transporter.sendMail({
        from,
        to: toEmail,
        subject,
        html,
        replyTo: fromEmailRaw,
        envelope: { from: fromEmailRaw, to: toEmail },
      });
      logger.info({ id: info.messageId, to: toEmail, template: templateKey, provider: "smtp" }, "Email sent");
      return { ok: true, id: info.messageId, provider: "smtp" };
    } catch (err: any) {
      logger.error({ err: err?.message, code: err?.code }, "SMTP send failed");
      return { ok: false, error: err?.message || "SMTP send failed", provider: "smtp" };
    }
  }

  if (resendError) return { ok: false, error: resendError, provider: "resend" };
  logger.warn("Neither RESEND_API_KEY nor SMTP_* configured; skipping email send");
  return { ok: false, error: "Email not configured" };
}

export interface OutreachEmailResult {
  outcome: "sent" | "failed" | "unknown";
  id?: string;
  provider?: string;
  error?: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
}

/**
 * Send marketing outreach with a stable Resend idempotency key. SMTP can accept
 * a message before a network error, so SMTP failures are always ambiguous and
 * must never be retried automatically.
 */
export async function sendOutreachEmail(opts: {
  toEmail: string;
  subject: string;
  html: string;
  idempotencyKey: string;
}): Promise<OutreachEmailResult> {
  const fromEmail =
    process.env.RESEND_FROM_EMAIL?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    process.env.SMTP_USER?.trim();
  const from = `915motors <${fromEmail || "onboarding@resend.dev"}>`;
  const apiKey = process.env.RESEND_API_KEY;

  if (apiKey) {
    try {
      const response = await fetch(RESEND_API, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": opts.idempotencyKey,
        },
        body: JSON.stringify({
          from,
          to: [opts.toEmail],
          subject: opts.subject,
          html: opts.html,
          reply_to: fromEmail,
        }),
      });
      const body = await response.text();
      let data: { id?: string; message?: string } = {};
      try { data = JSON.parse(body); } catch { /* status decides whether body parsing matters */ }
      if (response.ok) return { outcome: "sent", id: data.id, provider: "resend" };
      const error = data.message || `Resend returned HTTP ${response.status}`;
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"));
        return {
          outcome: "failed",
          provider: "resend",
          error,
          httpStatus: response.status,
          retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60,
        };
      }
      if (response.status >= 500) {
        return { outcome: "unknown", provider: "resend", error, httpStatus: response.status };
      }
      return { outcome: "failed", provider: "resend", error, httpStatus: response.status };
    } catch (err) {
      return {
        outcome: "unknown",
        provider: "resend",
        error: err instanceof Error ? err.message : "Resend request outcome is unknown",
      };
    }
  }

  const transporter = getSmtpTransporter();
  if (!transporter) {
    return { outcome: "failed", error: "Email provider is not configured" };
  }
  try {
    const info = await transporter.sendMail({
      from,
      to: opts.toEmail,
      subject: opts.subject,
      html: opts.html,
      replyTo: fromEmail,
      envelope: { from: fromEmail, to: opts.toEmail },
      headers: { "X-ShopOS-Outreach-ID": opts.idempotencyKey.slice(0, 120) },
    });
    return { outcome: "sent", id: info.messageId, provider: "smtp" };
  } catch (err) {
    return {
      outcome: "unknown",
      provider: "smtp",
      error: err instanceof Error ? err.message : "SMTP send outcome is unknown",
    };
  }
}
