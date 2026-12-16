import { pgTable, serial, text, integer, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { customersTable } from "./customers";
import { vehiclesTable } from "./vehicles";
import { employeesTable } from "./employees";
import { appointmentBookingServicesTable, appointmentResourcesTable } from "./appointment-booking";

export const appointmentsTable = pgTable("appointments", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customersTable.id),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id),
  assignedToId: integer("assigned_to_id").references(() => employeesTable.id),
  bookingServiceId: integer("booking_service_id").references(() => appointmentBookingServicesTable.id, { onDelete: "set null" }),
  bookingResourceId: integer("booking_resource_id").references(() => appointmentResourcesTable.id, { onDelete: "set null" }),
  bookingSource: text("booking_source").notNull().default("staff"),
  bookingManageTokenHash: text("booking_manage_token_hash"),
  bookingManageTokenExpiresAt: timestamp("booking_manage_token_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("scheduled"),
  serviceType: text("service_type").notNull(),
  description: text("description"),
  scheduledAt: timestamp("scheduled_at").notNull(),
  estimatedDuration: integer("estimated_duration"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("appointments_booking_manage_token_hash_unique").on(table.bookingManageTokenHash),
]);

export const insertAppointmentSchema = createInsertSchema(appointmentsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertAppointment = z.infer<typeof insertAppointmentSchema>;
export type Appointment = typeof appointmentsTable.$inferSelect;
