import { pgTable, serial, text, numeric, integer, timestamp, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { customerCategoriesTable } from "./customer_categories";

export const customersTable = pgTable("customers", {
  id: serial("id").primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  email: text("email"),
  phone: text("phone"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  notes: text("notes"),
  categoryId: integer("category_id").references(() => customerCategoriesTable.id),
  // Preferred contact channel for outbound notifications
  // ("email" | "sms" | "both"). Defaults to "email" for back-compat.
  preferredChannel: text("preferred_channel").notNull().default("email"),
  // Set true when a customer replies STOP to an SMS. All future SMS sends
  // are blocked until they text START/UNSTOP.
  smsOptOut: text("sms_opt_out").notNull().default("false"),
  smsMarketingConsent: boolean("sms_marketing_consent").notNull().default(false),
  smsMarketingConsentAt: timestamp("sms_marketing_consent_at", { withTimezone: true }),
  smsMarketingConsentSource: text("sms_marketing_consent_source"),
  smsMarketingOptOutAt: timestamp("sms_marketing_opt_out_at", { withTimezone: true }),
  smsMarketingOptOutSource: text("sms_marketing_opt_out_source"),
  emailMarketingConsent: boolean("email_marketing_consent").notNull().default(false),
  emailMarketingConsentAt: timestamp("email_marketing_consent_at", { withTimezone: true }),
  emailMarketingConsentSource: text("email_marketing_consent_source"),
  emailMarketingOptOut: boolean("email_marketing_opt_out").notNull().default(false),
  emailMarketingOptOutAt: timestamp("email_marketing_opt_out_at", { withTimezone: true }),
  timeZone: text("time_zone"),
  taxExempt: boolean("tax_exempt").notNull().default(false),
  taxExemptNumber: text("tax_exempt_number"),
  squareCustomerId: text("square_customer_id").unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertCustomerSchema = createInsertSchema(customersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCustomer = z.infer<typeof insertCustomerSchema>;
export type Customer = typeof customersTable.$inferSelect;
