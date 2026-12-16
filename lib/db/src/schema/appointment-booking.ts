import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { employeesTable } from "./employees";

export type BookingWorkHours = Record<
  string,
  Array<{ start: string; end: string }>
>;

export const appointmentResourcesTable = pgTable("appointment_resources", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  capacity: integer("capacity").notNull().default(1),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("appointment_resources_capacity_positive", sql`${table.capacity} > 0`),
  uniqueIndex("appointment_resources_name_unique").on(sql`lower(${table.name})`),
]);

export const appointmentBookingServicesTable = pgTable("appointment_booking_services", {
  id: serial("id").primaryKey(),
  resourceId: integer("resource_id").notNull().references(() => appointmentResourcesTable.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  durationMinutes: integer("duration_minutes").notNull(),
  isPublic: boolean("is_public").notNull().default(true),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("appointment_booking_services_duration_valid", sql`${table.durationMinutes} BETWEEN 5 AND 1440`),
  index("appointment_booking_services_active_sort_idx").on(table.active, table.sortOrder, table.name),
]);

export const appointmentBookingSettingsTable = pgTable("appointment_booking_settings", {
  id: integer("id").primaryKey().default(1),
  enabled: boolean("enabled").notNull().default(false),
  timeZone: text("time_zone").notNull().default("America/New_York"),
  workingHours: jsonb("working_hours").$type<BookingWorkHours>().notNull().default({
    monday: [{ start: "09:00", end: "17:00" }],
    tuesday: [{ start: "09:00", end: "17:00" }],
    wednesday: [{ start: "09:00", end: "17:00" }],
    thursday: [{ start: "09:00", end: "17:00" }],
    friday: [{ start: "09:00", end: "17:00" }],
    saturday: [],
    sunday: [],
  }),
  holidays: jsonb("holidays").$type<string[]>().notNull().default([]),
  minimumLeadMinutes: integer("minimum_lead_minutes").notNull().default(120),
  maximumDaysAhead: integer("maximum_days_ahead").notNull().default(60),
  slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(30),
  holdMinutes: integer("hold_minutes").notNull().default(5),
  confirmationPolicy: text("confirmation_policy").notNull().default("request"),
  defaultResourceId: integer("default_resource_id").references(() => appointmentResourcesTable.id, { onDelete: "set null" }),
  updatedById: integer("updated_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("appointment_booking_settings_singleton_check", sql`${table.id} = 1`),
  check("appointment_booking_settings_confirmation_policy_check", sql`${table.confirmationPolicy} IN ('request', 'confirm')`),
  check("appointment_booking_settings_lead_time_valid", sql`${table.minimumLeadMinutes} >= 0`),
  check("appointment_booking_settings_days_ahead_valid", sql`${table.maximumDaysAhead} BETWEEN 1 AND 180`),
  check("appointment_booking_settings_slot_interval_valid", sql`${table.slotIntervalMinutes} IN (15, 30, 60)`),
  check("appointment_booking_settings_hold_minutes_valid", sql`${table.holdMinutes} BETWEEN 1 AND 30`),
]);

export const appointmentBookingHoldsTable = pgTable("appointment_booking_holds", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull(),
  serviceId: integer("service_id").notNull().references(() => appointmentBookingServicesTable.id, { onDelete: "cascade" }),
  resourceId: integer("resource_id").notNull().references(() => appointmentResourcesTable.id, { onDelete: "cascade" }),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("appointment_booking_holds_token_hash_unique").on(table.tokenHash),
  index("appointment_booking_holds_resource_time_idx").on(table.resourceId, table.scheduledAt, table.expiresAt),
  check("appointment_booking_holds_duration_positive", sql`${table.durationMinutes} BETWEEN 5 AND 1440`),
]);

export const appointmentBookingRateLimitsTable = pgTable("appointment_booking_rate_limits", {
  id: serial("id").primaryKey(),
  ipHash: text("ip_hash").notNull(),
  scope: text("scope").notNull(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  requestCount: integer("request_count").notNull().default(0),
}, (table) => [
  uniqueIndex("appointment_booking_rate_limits_ip_scope_unique").on(table.ipHash, table.scope),
  index("appointment_booking_rate_limits_window_idx").on(table.windowStartedAt),
]);
