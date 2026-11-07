import { sql } from "drizzle-orm";
import { check, date, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const discountCodePoliciesTable = pgTable("discount_code_policies", {
  code: text("code").primaryKey(),
  expiresOn: date("expires_on"),
  redemptionLimit: integer("redemption_limit"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("discount_code_policies_limit_positive", sql`${t.redemptionLimit} IS NULL OR ${t.redemptionLimit} > 0`),
]);

export type DiscountCodePolicy = typeof discountCodePoliciesTable.$inferSelect;
