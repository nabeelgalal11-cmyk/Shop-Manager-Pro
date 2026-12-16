import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { customersTable } from "./customers";
import { employeesTable } from "./employees";
import { vehiclesTable } from "./vehicles";

export const outreachCampaignsTable = pgTable("outreach_campaigns", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  triggerType: text("trigger_type").notNull(),
  channel: text("channel").notNull(),
  status: text("status").notNull().default("draft"),
  offsetMinutes: integer("offset_minutes").notNull().default(0),
  timeZone: text("time_zone").notNull(),
  sendWindowStart: text("send_window_start").notNull().default("08:00"),
  sendWindowEnd: text("send_window_end").notNull().default("20:00"),
  subject: text("subject"),
  body: text("body").notNull(),
  createdById: integer("created_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  approvedById: integer("approved_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("outreach_campaign_trigger_check", sql`${t.triggerType} IN ('service_due', 'appointment', 'declined_work')`),
  check("outreach_campaign_channel_check", sql`${t.channel} IN ('sms', 'email')`),
  check("outreach_campaign_status_check", sql`${t.status} IN ('draft', 'active', 'paused', 'cancelled')`),
  check("outreach_campaign_offset_check", sql`${t.offsetMinutes} BETWEEN -43200 AND 43200`),
  check("outreach_campaign_window_check", sql`${t.sendWindowStart} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.sendWindowEnd} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.sendWindowStart} < ${t.sendWindowEnd}`),
  index("outreach_campaigns_status_idx").on(t.status, t.triggerType),
]);

export const outreachDeliveriesTable = pgTable("outreach_deliveries", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull().references(() => outreachCampaignsTable.id, { onDelete: "restrict" }),
  customerId: integer("customer_id").notNull().references(() => customersTable.id, { onDelete: "restrict" }),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id, { onDelete: "set null" }),
  sourceType: text("source_type").notNull(),
  sourceId: integer("source_id").notNull(),
  eventKey: text("event_key").notNull(),
  channel: text("channel").notNull(),
  status: text("status").notNull().default("scheduled"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
  attemptCount: integer("attempt_count").notNull().default(0),
  subjectSnapshot: text("subject_snapshot"),
  bodySnapshot: text("body_snapshot").notNull(),
  providerMessageId: text("provider_message_id"),
  failureReason: text("failure_reason"),
  suppressionReason: text("suppression_reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  attributionStatus: text("attribution_status").notNull().default("unknown"),
  responseAt: timestamp("response_at", { withTimezone: true }),
  responseMessageId: integer("response_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("outreach_deliveries_event_key_idx").on(t.eventKey),
  index("outreach_deliveries_due_idx").on(t.status, t.scheduledAt, t.nextAttemptAt),
  index("outreach_deliveries_customer_idx").on(t.customerId, t.createdAt),
  index("outreach_deliveries_campaign_idx").on(t.campaignId, t.createdAt),
  check("outreach_delivery_source_check", sql`${t.sourceType} IN ('service_due', 'appointment', 'declined_work')`),
  check("outreach_delivery_channel_check", sql`${t.channel} IN ('sms', 'email')`),
  check("outreach_delivery_status_check", sql`${t.status} IN ('scheduled', 'sending', 'sent', 'delivered', 'failed', 'suppressed', 'cancelled', 'unknown')`),
  check("outreach_delivery_attempts_check", sql`${t.attemptCount} >= 0`),
  check("outreach_delivery_attribution_check", sql`${t.attributionStatus} IN ('unknown', 'response')`),
]);

export const outreachWorkerStateTable = pgTable("outreach_worker_state", {
  id: integer("id").primaryKey().default(1),
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
  lastCompletedAt: timestamp("last_completed_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("outreach_worker_singleton_check", sql`${t.id} = 1`),
]);
