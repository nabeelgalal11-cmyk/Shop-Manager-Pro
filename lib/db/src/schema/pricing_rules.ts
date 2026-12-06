import { sql } from "drizzle-orm";
import { check, date, integer, numeric, pgTable, serial, timestamp } from "drizzle-orm/pg-core";
import { customerCategoriesTable } from "./customer_categories";
import { employeesTable } from "./employees";

export const partsPricingRulesTable = pgTable("parts_pricing_rules", {
  id: serial("id").primaryKey(),
  categoryId: integer("category_id").notNull().references(() => customerCategoriesTable.id, { onDelete: "cascade" }),
  minCost: numeric("min_cost", { precision: 10, scale: 2 }).notNull().default("0"),
  maxCostExclusive: numeric("max_cost_exclusive", { precision: 10, scale: 2 }),
  markupPct: numeric("markup_pct", { precision: 6, scale: 2 }).notNull(),
  minimumMarginPct: numeric("minimum_margin_pct", { precision: 5, scale: 2 }).notNull().default("0"),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
  createdById: integer("created_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  updatedById: integer("updated_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("parts_pricing_rules_cost_range_valid", sql`${t.minCost} >= 0 AND (${t.maxCostExclusive} IS NULL OR ${t.maxCostExclusive} > ${t.minCost})`),
  check("parts_pricing_rules_rates_valid", sql`${t.markupPct} >= 0 AND ${t.minimumMarginPct} BETWEEN 0 AND 100`),
  check("parts_pricing_rules_dates_valid", sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
]);

export const laborPricingRulesTable = pgTable("labor_pricing_rules", {
  id: serial("id").primaryKey(),
  categoryId: integer("category_id").notNull().references(() => customerCategoriesTable.id, { onDelete: "cascade" }),
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2 }).notNull(),
  minimumMarginPct: numeric("minimum_margin_pct", { precision: 5, scale: 2 }).notNull().default("0"),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
  createdById: integer("created_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  updatedById: integer("updated_by_id").references(() => employeesTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("labor_pricing_rules_rates_valid", sql`${t.hourlyRate} >= 0 AND ${t.minimumMarginPct} BETWEEN 0 AND 100`),
  check("labor_pricing_rules_dates_valid", sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
]);
