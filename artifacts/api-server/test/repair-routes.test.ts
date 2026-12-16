import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import type { Server } from "node:http";
import { eq } from "drizzle-orm";
import {
  db, pool, customersTable, employeesTable, rolePermissionsTable, vehiclesTable,
} from "@workspace/db";
import app from "../src/app.ts";
import {
  createRepairOrder, createRevision, decideRevision, getRepairOrderWorkflow, replaceDraftItems, sendRevision,
} from "../src/lib/repair-workflow.ts";

const prefix = `__repair_route_test_${process.pid}_${Date.now()}__`;
const password = `${prefix}password`;
let server: Server;
let base: string;
let customerId: number;
let vehicleId: number;
let adminUsername: string;
let advisorUsername: string;

async function request(path: string, init: RequestInit = {}, cookie?: string) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (cookie) headers.set("cookie", cookie);
  return fetch(`${base}${path}`, { ...init, headers });
}

async function login(username: string) {
  const response = await request("/api/auth/login", {
    method: "POST", body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200);
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie);
  return setCookie.split(";")[0];
}

async function cleanup() {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select ro.id from repair_orders ro join customers c on c.id=ro.customer_id where c.last_name like $1`,
      [`${prefix}%`],
    );
    const repairOrderIds = rows.map((row) => row.id);
    const triggerTables = [
      "estimate_approvals", "estimate_approval_items", "repair_order_events",
      "estimate_revisions", "estimate_items",
    ];
    if (repairOrderIds.length) {
      for (const table of triggerTables) await client.query(`alter table ${table} disable trigger user`);
    }
    await client.query(`delete from declined_work_events where recommendation_id in
      (select id from declined_work_recommendations
       where source_repair_order_id in (
         select ro.id from repair_orders ro join customers c on c.id=ro.customer_id where c.last_name like $1
       ))`, [`${prefix}%`]);
    await client.query(`delete from declined_work_recommendations where source_repair_order_id in (
      select ro.id from repair_orders ro join customers c on c.id=ro.customer_id where c.last_name like $1
    )`, [`${prefix}%`]);
    if (repairOrderIds.length) {
      await client.query("delete from repair_order_work_items where repair_order_id=any($1::int[])", [repairOrderIds]);
      await client.query(`delete from estimate_approval_items where approval_id in
        (select ea.id from estimate_approvals ea
         join estimate_revisions er on er.id=ea.estimate_revision_id
         where er.repair_order_id=any($1::int[]))`, [repairOrderIds]);
      await client.query(`delete from estimate_approvals where estimate_revision_id in
        (select id from estimate_revisions where repair_order_id=any($1::int[]))`, [repairOrderIds]);
      await client.query(`delete from estimate_items where estimate_revision_id in
        (select id from estimate_revisions where repair_order_id=any($1::int[]))`, [repairOrderIds]);
      await client.query("delete from estimate_revisions where repair_order_id=any($1::int[])", [repairOrderIds]);
    }
    await client.query(
      "delete from repair_orders where customer_id in (select id from customers where last_name like $1)",
      [`${prefix}%`],
    );
    if (repairOrderIds.length) {
      for (const table of triggerTables.reverse()) await client.query(`alter table ${table} enable trigger user`);
    }
    await client.query("delete from vehicles where customer_id in (select id from customers where last_name like $1)", [`${prefix}%`]);
    await client.query("delete from customers where last_name like $1", [`${prefix}%`]);
    await client.query("delete from employees where last_name like $1", [`${prefix}%`]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

before(async () => {
  await cleanup();
  const passwordHash = await bcrypt.hash(password, 4);
  adminUsername = `${prefix}admin`.toLowerCase();
  advisorUsername = `${prefix}advisor`.toLowerCase();
  await db.insert(employeesTable).values([
    { firstName: "Route", lastName: `${prefix}admin`, username: adminUsername, passwordHash, role: "admin", roles: ["admin"], active: true },
    { firstName: "Route", lastName: `${prefix}advisor`, username: advisorUsername, passwordHash, role: "advisor", roles: ["advisor"], active: true },
  ]);
  await db.insert(rolePermissionsTable).values([
    { role: "advisor", resource: "estimates", action: "create" },
    { role: "advisor", resource: "estimates", action: "view" },
  ]).onConflictDoNothing();
  [customerId] = (await db.insert(customersTable).values({ firstName: "Route", lastName: `${prefix}customer` }).returning({ id: customersTable.id })).map((x) => x.id);
  [vehicleId] = (await db.insert(vehiclesTable).values({ customerId, year: 2020, make: "Route", model: "Fixture" }).returning({ id: vehiclesTable.id })).map((x) => x.id);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      base = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await cleanup();
});

test("staff repair route rejects unauthenticated requests", async () => {
  assert.equal((await request("/api/repair-orders")).status, 401);
});

test("real auth session creates an RO and customer/vehicle mismatch is rejected by API", async () => {
  const cookie = await login(adminUsername);
  const created = await request("/api/repair-orders", {
    method: "POST", body: JSON.stringify({
      customerId,
      vehicleId,
      promisedAt: "2026-09-30T00:00:00.000Z",
      openedAt: "2026-09-29T00:00:00.000Z",
    }),
  }, cookie);
  assert.equal(created.status, 201);
  const createdOrder = await created.json() as {
    id: number; version: number; openedAt: string; createdAt: string; promisedAt: string;
  };
  assert.equal(createdOrder.promisedAt, "2026-09-30T00:00:00.000Z");
  assert.equal(createdOrder.openedAt, "2026-09-29T00:00:00.000Z");

  const updated = await request(`/api/repair-orders/${createdOrder.id}/intake`, {
    method: "PATCH",
    body: JSON.stringify({ version: createdOrder.version, openedAt: "2026-09-25T00:00:00.000Z" }),
  }, cookie);
  assert.equal(updated.status, 200);
  const updatedOrder = await updated.json() as { openedAt: string; createdAt: string };
  assert.equal(updatedOrder.openedAt, "2026-09-25T00:00:00.000Z");
  assert.equal(updatedOrder.createdAt, createdOrder.createdAt);

  const [other] = await db.insert(customersTable).values({ firstName: "Wrong", lastName: `${prefix}wrong` }).returning();
  const mismatch = await request("/api/repair-orders", {
    method: "POST", body: JSON.stringify({ customerId: other.id, vehicleId }),
  }, cookie);
  assert.equal(mismatch.status, 422);
});

test("advisor cannot create a revision on another advisor/admin aggregate", async () => {
  const admin = await login(adminUsername);
  const response = await request("/api/repair-orders", {
    method: "POST", body: JSON.stringify({ customerId, vehicleId }),
  }, admin);
  const ro = await response.json() as { id: number };
  const advisor = await login(advisorUsername);
  const denied = await request(`/api/repair-orders/${ro.id}/revisions`, {
    method: "POST", body: JSON.stringify({ kind: "estimate" }),
  }, advisor);
  assert.equal(denied.status, 403);
});

test("declined-work recommendations are visible only to the owning advisor and managers", async () => {
  const [admin] = await db.select({ id: employeesTable.id }).from(employeesTable)
    .where(eq(employeesTable.username, adminUsername));
  const ro = await createRepairOrder({ customerId, vehicleId }, admin.id);
  const revision = await createRevision(ro.id, "estimate", admin.id);
  await replaceDraftItems(revision.id, [
    { position: 1, kind: "labor", description: "Approved inspection", quantity: 1, unitPrice: 50 },
    { position: 2, kind: "fee", description: "Declined shop fee", quantity: 1, unitPrice: 10 },
  ], admin.id);
  const sent = await sendRevision(revision.id, admin.id);
  const item = (await getRepairOrderWorkflow(ro.id)).revisions[0].items[0];
  await decideRevision(sent.publicToken!, {
    signerName: "Route Test", decision: "approved",
    approvedItemIds: [item.id], declinedItemIds: [(await getRepairOrderWorkflow(ro.id)).revisions[0].items[1].id],
  });

  const adminCookie = await login(adminUsername);
  const visible = await request(`/api/repair-orders/declined-work?vehicleId=${vehicleId}`, {}, adminCookie);
  assert.equal(visible.status, 200);
  const list = await visible.json() as { data: Array<{ sourceRepairOrderId: number; description: string }> };
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].sourceRepairOrderId, ro.id);
  assert.equal(list.data[0].description, "Declined shop fee");

  const advisorCookie = await login(advisorUsername);
  const hidden = await request(`/api/repair-orders/declined-work?vehicleId=${vehicleId}`, {}, advisorCookie);
  assert.equal(hidden.status, 200);
  assert.deepEqual(await hidden.json(), { data: [] });
});

test("advisor without inventory write permissions cannot create, edit, adjust, or delete inventory", async () => {
  const advisor = await login(advisorUsername);
  const attempts: Array<[string, RequestInit]> = [
    ["/api/inventory", { method: "POST", body: JSON.stringify({}) }],
    ["/api/inventory/1", { method: "PUT", body: JSON.stringify({ quantity: 1 }) }],
    ["/api/inventory/1/opening-stock", { method: "POST", body: JSON.stringify({}) }],
    ["/api/inventory/1", { method: "DELETE" }],
  ];

  for (const [path, init] of attempts) {
    const response = await request(path, init, advisor);
    assert.equal(response.status, 403, `${init.method} ${path} must require inventory permissions`);
  }
});

test("report export rejects impossible calendar dates instead of broadening the range", async () => {
  const admin = await login(adminUsername);
  const response = await request("/api/exports/invoices.csv?from=2026-02-30", {}, admin);

  assert.equal(response.status, 400);
  const body = await response.json() as { error: string };
  assert.match(body.error, /from must be a valid calendar date/);
});