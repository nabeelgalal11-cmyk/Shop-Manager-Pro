import { pgTable, serial, text, integer, boolean, date, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { customersTable } from "./customers";
import { vehiclesTable } from "./vehicles";
import { repairOrdersTable } from "./repair_orders";

export const remindersTable = pgTable("reminders", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customersTable.id),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id),
  repairOrderId: integer("repair_order_id").references(() => repairOrdersTable.id),
  labelPrinted: boolean("label_printed").notNull().default(false),
  serviceType: text("service_type").notNull(),
  dueDate: date("due_date").notNull(),
  dueMileage: integer("due_mileage"),
  sent: boolean("sent").notNull().default(false),
  sentAt: timestamp("sent_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("reminders_repair_order_idx").on(t.repairOrderId),
]);

export const insertReminderSchema = createInsertSchema(remindersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertReminder = z.infer<typeof insertReminderSchema>;
export type Reminder = typeof remindersTable.$inferSelect;
