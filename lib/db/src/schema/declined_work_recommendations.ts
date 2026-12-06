import { sql } from "drizzle-orm";
import {
  boolean, check, index, integer, jsonb, numeric, pgEnum, pgTable, serial, text, timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";
import { employeesTable } from "./employees";
import { customersTable } from "./customers";
import { vehiclesTable } from "./vehicles";
import { repairOrdersTable } from "./repair_orders";
import { estimateApprovalItemsTable } from "./estimate_approval_items";
import { estimateItemsTable, estimateItemKindEnum } from "./estimate_items";
import { estimateRevisionsTable } from "./estimate_revisions";

export const declinedWorkStatusEnum = pgEnum("declined_work_status", [
  "open", "deferred", "completed_elsewhere", "superseded", "closed", "carried_forward",
]);

/** Mutable advisor workflow is separate from immutable customer approvals and estimate lines. */
export const declinedWorkRecommendationsTable = pgTable("declined_work_recommendations", {
  id: serial("id").primaryKey(),
  sourceApprovalItemId: integer("source_approval_item_id").notNull().references(() => estimateApprovalItemsTable.id, { onDelete: "restrict" }),
  sourceEstimateItemId: integer("source_estimate_item_id").notNull().references(() => estimateItemsTable.id, { onDelete: "restrict" }),
  sourceRevisionId: integer("source_revision_id").notNull().references(() => estimateRevisionsTable.id, { onDelete: "restrict" }),
  sourceRepairOrderId: integer("source_repair_order_id").notNull().references(() => repairOrdersTable.id, { onDelete: "restrict" }),
  customerId: integer("customer_id").notNull().references(() => customersTable.id, { onDelete: "restrict" }),
  vehicleId: integer("vehicle_id").notNull().references(() => vehiclesTable.id, { onDelete: "restrict" }),
  descriptionSnapshot: text("description_snapshot").notNull(),
  kind: estimateItemKindEnum("kind").notNull(),
  originalQuantity: numeric("original_quantity", { precision: 14, scale: 3 }).notNull(),
  originalUnitPrice: numeric("original_unit_price", { precision: 14, scale: 2 }).notNull(),
  originalQuotedAmount: numeric("original_quoted_amount", { precision: 14, scale: 2 }).notNull(),
  priceIncludesTaxSnapshot: boolean("price_includes_tax_snapshot").notNull().default(false),
  originalMileage: integer("original_mileage"),
  declinedAt: timestamp("declined_at", { withTimezone: true }).notNull(),
  priority: text("priority").notNull().default("normal"),
  status: declinedWorkStatusEnum("status").notNull().default("open"),
  assignedToId: integer("assigned_to_id").references(() => employeesTable.id, { onDelete: "set null" }),
  nextFollowUpAt: timestamp("next_follow_up_at", { withTimezone: true }),
  resolutionNote: text("resolution_note"),
  carriedToRepairOrderId: integer("carried_to_repair_order_id").references(() => repairOrdersTable.id, { onDelete: "restrict" }),
  carriedToRevisionId: integer("carried_to_revision_id").references(() => estimateRevisionsTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("declined_work_source_approval_item_unique").on(t.sourceApprovalItemId),
  index("declined_work_customer_vehicle_status_idx").on(t.customerId, t.vehicleId, t.status),
  index("declined_work_status_followup_idx").on(t.status, t.nextFollowUpAt),
  index("declined_work_owner_idx").on(t.assignedToId, t.status),
  check("declined_work_priority_check", sql`${t.priority} IN ('low', 'normal', 'high', 'urgent')`),
  check("declined_work_quote_nonnegative", sql`${t.originalQuantity} > 0 AND ${t.originalUnitPrice} >= 0 AND ${t.originalQuotedAmount} >= 0`),
  check("declined_work_carry_pair_check", sql`(${t.carriedToRepairOrderId} IS NULL) = (${t.carriedToRevisionId} IS NULL)`),
]);

export const declinedWorkEventsTable = pgTable("declined_work_events", {
  id: serial("id").primaryKey(),
  recommendationId: integer("recommendation_id").notNull().references(() => declinedWorkRecommendationsTable.id, { onDelete: "restrict" }),
  actorId: integer("actor_id").references(() => employeesTable.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("declined_work_events_recommendation_idx").on(t.recommendationId, t.occurredAt),
  check("declined_work_event_type_check", sql`${t.eventType} IN ('created', 'updated', 'deferred', 'reopened', 'completed_elsewhere', 'superseded', 'closed', 'carried_forward')`),
]);

