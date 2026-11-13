import assert from "node:assert/strict";
import test, { mock } from "node:test";
import express from "express";
import { once } from "node:events";
import { db, remindersTable, repairOrdersTable, customersTable } from "@workspace/db";
import { PgDialect } from "drizzle-orm/pg-core";
import router from "../src/routes/reminders.js";
import { reminderInputSchema, nextReminderState } from "../src/lib/service-reminder-input.js";

const input = {
  customerId: 10, vehicleId: 20, repairOrderId: 30,
  serviceType: "Oil Change", dueDate: "2027-05-12", dueMileage: 85000,
};

test("calendar dates and whole odometer readings are validated", () => {
  assert.equal(reminderInputSchema.safeParse(input).success, true);
  for (const dueDate of ["2027-02-29", "2027-04-31", "not a date", "2027-05-12T00:00:00Z"]) {
    assert.equal(reminderInputSchema.safeParse({ ...input, dueDate }).success, false);
  }
  for (const dueMileage of [-1, 1.5, 2147483648, "85000"]) {
    assert.equal(reminderInputSchema.safeParse({ ...input, dueMileage }).success, false);
  }
  assert.equal(reminderInputSchema.safeParse({ ...input, dueDate: "2028-02-29" }).success, true);
});

test("printing and customer email states stay separate; changed label contents need reprinting", () => {
  const sentAt = new Date("2026-11-12T12:00:00Z");
  const current = { ...input, labelPrinted: true, sent: true, sentAt };
  assert.deepEqual(nextReminderState(current, input), { labelPrinted: true, sent: true, sentAt });
  assert.deepEqual(nextReminderState(current, { ...input, dueMileage: 90000, labelPrinted: true }),
    { labelPrinted: false, sent: false, sentAt: null });
  assert.equal(nextReminderState({ ...current, labelPrinted: false }, { ...input, labelPrinted: true }).labelPrinted, true);
});

test("oil reminder routes save, reload, edit, acknowledge printing, reject duplicates and mismatched vehicles", async () => {
  // Exercise the actual router with an in-memory DB adapter: no shop records or emails touched.
  let stored: any;
  const dialect = new PgDialect();
  const select = mock.method(db, "select", (fields?: any) => ({
    from(table: any) {
      let condition: any;
      const query: any = {
        where(value: any) { condition = value; return query; },
        orderBy() { return query; }, limit() { return query; }, offset() { return query; },
        then(resolve: any) {
          if (table === repairOrdersTable) return Promise.resolve([{
            id: 30, customerId: 10, vehicleId: 20, status: "completed", mileageIn: 80000, mileageOut: 80010,
          }]).then(resolve);
          if (table === remindersTable) {
            const sql = condition ? dialect.sqlToQuery(condition) : undefined;
            if (sql?.sql.includes("repair_order_id")) assert.ok(sql.params.includes(30), "list filters by the actual repair order");
            return Promise.resolve(fields ? [{ count: stored ? 1 : 0 }] : stored ? [stored] : []).then(resolve);
          }
          return Promise.resolve(table === customersTable ? [{ id: 10 }] : [{ id: 20 }]).then(resolve);
        },
      };
      return query;
    },
  }) as any);
  const insert = mock.method(db, "insert", (() => ({
    values(values: any) {
      return { onConflictDoNothing() { return { returning: async () => {
        if (stored) return [];
        stored = { id: 1, ...values, sentAt: null };
        return [stored];
      } }; } };
    },
  })) as any);
  const update = mock.method(db, "update", (() => ({
    set(values: any) { return { where() { return { returning: async () => {
      stored = { ...stored, ...values }; return [stored];
    } }; } }; },
  })) as any);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (!req.headers["x-test-guest"]) (req as any).user = { id: 1, roles: ["admin"] };
    next();
  });
  app.use("/reminders", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const request = (path: string, method = "GET", data?: any) => fetch(`http://127.0.0.1:${address.port}/reminders${path}`, {
    method, headers: { "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined,
  });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/reminders`, {
      headers: { "x-test-guest": "true" },
    })).status, 401);
    assert.equal((await request("", "POST", { ...input, vehicleId: 99 })).status, 400);
    assert.equal((await request("", "POST", { ...input, dueMileage: 80000 })).status, 400);
    assert.equal((await request("", "POST", { ...input, dueMileage: null })).status, 400);
    assert.equal((await request("", "POST", input)).status, 201);
    assert.equal((await request("", "POST", input)).status, 409);
    const result = await (await request("?repairOrderId=30")).json();
    assert.equal(result.data[0].dueDate, "2027-05-12");
    assert.equal(result.data[0].labelPrinted, false);
    assert.equal((await request("/1", "PUT", { ...input, labelPrinted: true })).status, 200);
    assert.equal(stored.labelPrinted, true);
    assert.equal(stored.sent, false, "printed is not emailed");
    assert.equal((await request("/1", "PUT", { ...input, dueMileage: 90000 })).status, 200);
    assert.equal(stored.labelPrinted, false);
    assert.equal(stored.repairOrderId, 30);
    assert.equal((await request("/1", "PUT", { ...input, repairOrderId: 99 })).status, 400);
    assert.equal((await request("?repairOrderId=bad")).status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    select.mock.restore(); insert.mock.restore(); update.mock.restore();
  }
});
