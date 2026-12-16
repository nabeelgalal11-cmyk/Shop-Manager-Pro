import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { eq } from "drizzle-orm";
import type { SendSmsOpts, SendSmsResult } from "../src/lib/sms.js";

const apiRoot = process.cwd();
const workspaceRoot = path.resolve(apiRoot, "../..");
const migrationPath = path.join(workspaceRoot, "lib/db/migrations/2026-12-16_customer_outreach.sql");
const baseSchemaSql = `
  CREATE TABLE customer_categories (id serial PRIMARY KEY);
  CREATE TABLE employees (id serial PRIMARY KEY);
  CREATE TABLE customers (
    id serial PRIMARY KEY,
    first_name text NOT NULL,
    last_name text NOT NULL,
    email text,
    phone text,
    address text,
    city text,
    state text,
    zip text,
    notes text,
    category_id integer REFERENCES customer_categories(id),
    preferred_channel text NOT NULL DEFAULT 'email',
    sms_opt_out text NOT NULL DEFAULT 'false',
    tax_exempt boolean NOT NULL DEFAULT false,
    tax_exempt_number text,
    square_customer_id text UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE vehicles (
    id serial PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES customers(id),
    vin text,
    license_plate text,
    fleet_number text,
    year integer NOT NULL,
    make text NOT NULL,
    model text NOT NULL,
    trim text,
    color text,
    mileage integer,
    engine_type text,
    transmission_type text,
    notes text,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE appointments (
    id serial PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES customers(id),
    vehicle_id integer REFERENCES vehicles(id),
    assigned_to_id integer REFERENCES employees(id),
    status text NOT NULL DEFAULT 'scheduled',
    service_type text NOT NULL,
    description text,
    scheduled_at timestamp NOT NULL,
    estimated_duration integer,
    notes text,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE repair_orders (
    id serial PRIMARY KEY,
    customer_id integer
  );
  CREATE TABLE invoices (
    id serial PRIMARY KEY,
    repair_order_id integer,
    total numeric(12, 2),
    amount_paid numeric(12, 2)
  );
  CREATE TABLE messages (
    id serial PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    repair_order_id integer,
    estimate_id integer,
    invoice_id integer,
    direction text NOT NULL,
    channel text NOT NULL DEFAULT 'sms',
    from_number text,
    to_number text,
    body text NOT NULL,
    status text NOT NULL DEFAULT 'queued',
    failure_reason text,
    twilio_sid text,
    read_at timestamp,
    sent_by_user_id integer,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE shop_settings (
    id serial PRIMARY KEY,
    labor_rate numeric(10, 2) NOT NULL DEFAULT 95,
    shop_name text,
    address_line1 text,
    address_line2 text,
    city text,
    state text,
    postal_code text,
    phone text,
    email text,
    ein text,
    website text,
    additional_info text,
    stripe_publishable_key text,
    stripe_secret_key text,
    stripe_webhook_secret text,
    stripe_ach_enabled boolean NOT NULL DEFAULT false,
    twilio_account_sid text,
    twilio_auth_token text,
    twilio_from_number text,
    production_backup_success_date date,
    production_backup_lock_token text,
    production_backup_lock_date date,
    production_backup_lock_until timestamptz,
    production_backup_last_attempt_at timestamptz,
    production_backup_last_error text,
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE role_permissions (
    id serial PRIMARY KEY,
    role text NOT NULL,
    resource text NOT NULL,
    action text NOT NULL,
    UNIQUE (role, resource, action)
  );
`;

let dataDirectory = "";
let serverLog = "";
let socketDirectory = "";
let databaseUrl = "";
let pgPort = 0;
let postgresStarted = false;
let db: any;
let pool: { end(): Promise<void> } | undefined;
let schema: any;
let worker: any;
let twilioRouter: any;
let twilioSdk: any;
let express: any;
let customersRouter: any;
let applyOptOutKeyword: any;
let oldEnvironment: Record<string, string | undefined> = {};

function run(command: string, args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      if (!address || typeof address === "string") {
        listener.close();
        reject(new Error("Could not allocate a local PostgreSQL port"));
        return;
      }
      listener.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

before(async () => {
  for (const key of ["DATABASE_URL", "NODE_ENV", "OUTREACH_UNSUBSCRIBE_SECRET", "PUBLIC_BASE_URL"]) {
    oldEnvironment[key] = process.env[key];
  }
  const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "outreach-worker-test-"));
  dataDirectory = path.join(tempDirectory, "data");
  serverLog = path.join(tempDirectory, "postgres.log");
  socketDirectory = path.join(tempDirectory, "socket");
  mkdirSync(socketDirectory);
  pgPort = await allocatePort();
  databaseUrl = `postgresql://postgres@127.0.0.1:${pgPort}/postgres`;

  execFileSync("initdb", [
    "-D", dataDirectory, "--auth=trust", "--username=postgres", "--no-instructions",
  ]);
  execFileSync("pg_ctl", [
    "-D", dataDirectory, "-l", serverLog,
    "-o", `-h 127.0.0.1 -p ${pgPort} -k ${socketDirectory}`,
    "-w", "-t", "20", "start",
  ]);
  postgresStarted = true;

  process.env.DATABASE_URL = databaseUrl;
  process.env.NODE_ENV = "test";
  process.env.OUTREACH_UNSUBSCRIBE_SECRET = "test-only-secret";
  process.env.PUBLIC_BASE_URL = "https://shop.example.test";
  run("psql", [databaseUrl, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", baseSchemaSql]);
  run("psql", [databaseUrl, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", migrationPath]);

  schema = require("@workspace/db");
  db = schema.db;
  pool = schema.pool;
  worker = require("../src/lib/outreach-worker.ts");
  twilioRouter = require("../src/routes/twilio.ts").default;
  customersRouter = require("../src/routes/customers.ts").default;
  applyOptOutKeyword = require("../src/lib/sms.ts").applyOptOutKeyword;
  twilioSdk = require("twilio");
  express = require("express");
  await db.insert(schema.shopSettingsTable).values({
    twilioAccountSid: "ACtest-only-account",
    twilioAuthToken: "test-only-token",
    twilioFromNumber: "+15555550000",
  });
});

after(async () => {
  await pool?.end();
  if (postgresStarted) {
    execFileSync("pg_ctl", ["-D", dataDirectory, "-m", "immediate", "-w", "stop"]);
  }
  if (dataDirectory) rmSync(path.dirname(dataDirectory), { recursive: true, force: true });
  for (const [key, value] of Object.entries(oldEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  run("psql", [
    databaseUrl,
    "-X",
    "-q",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    "TRUNCATE outreach_deliveries, outreach_campaigns, appointments, vehicles, customers RESTART IDENTITY CASCADE",
  ]);
});

async function createFixture(options: {
  channel?: "sms" | "email";
  offsetMinutes?: number;
  smsOptOut?: string;
  phone?: string;
} = {}) {
  const now = new Date();
  const [customer] = await db.insert(schema.customersTable).values({
    firstName: "Test",
    lastName: "Customer",
    email: "customer@example.test",
    phone: options.phone || "+15555550123",
    preferredChannel: options.channel || "sms",
    smsOptOut: options.smsOptOut || "false",
    smsMarketingConsent: true,
    smsMarketingConsentAt: now,
    smsMarketingConsentSource: "test fixture",
    emailMarketingConsent: true,
    emailMarketingConsentAt: now,
    emailMarketingConsentSource: "test fixture",
    timeZone: "UTC",
  }).returning();
  const [vehicle] = await db.insert(schema.vehiclesTable).values({
    customerId: customer.id,
    year: 2021,
    make: "Test",
    model: "Vehicle",
  }).returning();
  const [appointment] = await db.insert(schema.appointmentsTable).values({
    customerId: customer.id,
    vehicleId: vehicle.id,
    status: "scheduled",
    serviceType: "Inspection",
    scheduledAt: new Date(now.getTime() + 2 * 60 * 60_000),
  }).returning();
  const [campaign] = await db.insert(schema.outreachCampaignsTable).values({
    name: "Test appointment journey",
    triggerType: "appointment",
    channel: options.channel || "sms",
    status: "active",
    offsetMinutes: options.offsetMinutes ?? -1440,
    timeZone: "UTC",
    sendWindowStart: "00:00",
    sendWindowEnd: "23:59",
    subject: options.channel === "email" ? "Appointment for {{customerName}}" : null,
    body: "Hello {{customerName}}",
    approvedAt: now,
  }).returning();
  return { customer, vehicle, appointment, campaign };
}

function withProviders(options: {
  sms?: (args: SendSmsOpts) => Promise<SendSmsResult>;
  email?: (args: any) => Promise<any>;
}) {
  return worker.setOutreachProviderAdaptersForTest({
    ...(options.sms ? { sendSms: options.sms } : {}),
    ...(options.email ? { sendEmail: options.email } : {}),
  });
}

async function findDelivery(eventKey: string) {
  const [delivery] = await db.select().from(schema.outreachDeliveriesTable)
    .where(eq(schema.outreachDeliveriesTable.eventKey, eventKey));
  return delivery;
}

async function sendInboundSms(from: string, messageSid: string) {
  const app = express();
  app.use("/twilio", express.urlencoded({ extended: false }), twilioRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as { port: number };
  const params = {
    From: from,
    To: "+15555550000",
    Body: "Thanks, I will be there.",
    MessageSid: messageSid,
  };
  const signatureUrl = `${process.env.PUBLIC_BASE_URL}/twilio/inbound`;
  const signature = twilioSdk.getExpectedTwilioSignature(
    "test-only-token",
    signatureUrl,
    params,
  );
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/twilio/inbound`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": signature,
      },
      body: new URLSearchParams(params),
    });
    return { status: response.status, body: await response.text() };
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
  }
}

async function updateCustomer(customerId: number, body: Record<string, unknown>) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: () => void) => {
    req.user = { id: 1, roles: ["admin"] };
    next();
  });
  app.use("/customers", customersRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as { port: number };
  try {
    return await fetch(`http://127.0.0.1:${address.port}/customers/${customerId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
  }
}

test("an approved appointment sends once despite repeated worker runs", async () => {
  const fixture = await createFixture();
  let calls = 0;
  const restore = withProviders({
    sms: async () => {
      calls += 1;
      return { ok: true, messageId: calls, twilioSid: `test-sid-${calls}` };
    },
  });
  try {
    const [first, second] = await Promise.all([
      worker.processOutreachWorker(),
      worker.processOutreachWorker(),
    ]);
    const key = `${fixture.campaign.id}:appointment:${fixture.appointment.id}`;
    const delivery = await findDelivery(key);
    assert.equal(first.sent + second.sent, 1);
    assert.equal(first.processed + second.processed, 1);
    assert.equal(calls, 1);
    assert.equal(delivery.status, "sent");
    assert.equal(delivery.attemptCount, 1);
  } finally {
    restore();
  }
});

test("pausing holds scheduled work until the campaign resumes", async () => {
  const restore = withProviders({ sms: async () => ({ ok: true, twilioSid: "test-resume" }) });
  try {
    const resumable = await createFixture({ offsetMinutes: 0 });
    await worker.processOutreachWorker();
    const resumeKey = `${resumable.campaign.id}:appointment:${resumable.appointment.id}`;
    await db.update(schema.outreachCampaignsTable).set({ status: "paused" })
      .where(eq(schema.outreachCampaignsTable.id, resumable.campaign.id));
    await worker.processOutreachWorker();
    assert.equal((await findDelivery(resumeKey)).status, "scheduled");

    await db.update(schema.outreachCampaignsTable).set({ status: "active", offsetMinutes: -1440 })
      .where(eq(schema.outreachCampaignsTable.id, resumable.campaign.id));
    const resumed = await worker.processOutreachWorker();
    assert.equal(resumed.sent, 1);
    assert.equal((await findDelivery(resumeKey)).status, "sent");
  } finally {
    restore();
  }
});

test("scheduled work is cancelled when its appointment is no longer active", async () => {
  const stale = await createFixture({ offsetMinutes: 0 });
  const restore = withProviders({ sms: async () => ({ ok: true, twilioSid: "not-sent" }) });
  try {
    await worker.processOutreachWorker();
    const staleKey = `${stale.campaign.id}:appointment:${stale.appointment.id}`;
    await db.update(schema.appointmentsTable).set({ status: "cancelled" })
      .where(eq(schema.appointmentsTable.id, stale.appointment.id));
    await worker.processOutreachWorker();
    const cancelled = await findDelivery(staleKey);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.suppressionReason, "source_no_longer_active");
  } finally {
    restore();
  }
});

test("a definitive rate limit retries safely with the same durable delivery", async () => {
  const retryFixture = await createFixture();
  let retryCalls = 0;
  const restoreRetry = withProviders({
    sms: async () => {
      retryCalls += 1;
      return retryCalls === 1
        ? { ok: false, reason: "send_failed", httpStatus: 429, error: "rate limited" }
        : { ok: true, twilioSid: "test-after-retry" };
    },
  });
  try {
    const first = await worker.processOutreachWorker();
    const retryKey = `${retryFixture.campaign.id}:appointment:${retryFixture.appointment.id}`;
    let delivery = await findDelivery(retryKey);
    assert.equal(first.rescheduled, 1);
    assert.equal(delivery.status, "failed");
    await db.update(schema.outreachDeliveriesTable).set({
      nextAttemptAt: new Date(Date.now() - 1_000),
    }).where(eq(schema.outreachDeliveriesTable.id, delivery.id));
    const second = await worker.processOutreachWorker();
    delivery = await findDelivery(retryKey);
    assert.equal(second.sent, 1);
    assert.equal(delivery.status, "sent");
    assert.equal(delivery.attemptCount, 2);
    assert.equal(retryCalls, 2);
  } finally {
    restoreRetry();
  }
});

test("an ambiguous provider result stays unknown and is never automatically retried", async () => {
  const unknownFixture = await createFixture();
  let unknownCalls = 0;
  const restoreUnknown = withProviders({
    sms: async () => {
      unknownCalls += 1;
      return { ok: false, reason: "unknown", error: "provider outcome uncertain" };
    },
  });
  try {
    await worker.processOutreachWorker();
    const unknownKey = `${unknownFixture.campaign.id}:appointment:${unknownFixture.appointment.id}`;
    const delivery = await findDelivery(unknownKey);
    assert.equal(delivery.status, "unknown");
    await worker.processOutreachWorker();
    assert.equal(unknownCalls, 1);
    assert.equal((await findDelivery(unknownKey)).status, "unknown");
  } finally {
    restoreUnknown();
  }
});

test("expired sending leases become unknown without repeating the provider call", async () => {
  const fixture = await createFixture();
  const eventKey = `${fixture.campaign.id}:appointment:${fixture.appointment.id}`;
  await db.insert(schema.outreachDeliveriesTable).values({
    campaignId: fixture.campaign.id,
    customerId: fixture.customer.id,
    vehicleId: fixture.vehicle.id,
    sourceType: "appointment",
    sourceId: fixture.appointment.id,
    eventKey,
    channel: "sms",
    status: "sending",
    scheduledAt: new Date(Date.now() - 60_000),
    leaseExpiresAt: new Date(Date.now() - 1_000),
    firstAttemptAt: new Date(Date.now() - 6 * 60_000),
    attemptCount: 1,
    bodySnapshot: "Hello Test Customer",
  });
  let calls = 0;
  const restore = withProviders({ sms: async () => { calls += 1; return { ok: true }; } });
  try {
    await worker.processOutreachWorker();
    const delivery = await findDelivery(eventKey);
    assert.equal(delivery.status, "unknown");
    assert.equal(calls, 0);
  } finally {
    restore();
  }
});

test("email delivery uses a provider double and carries a stable idempotency key", async () => {
  const fixture = await createFixture({ channel: "email" });
  let call: any;
  const restore = withProviders({
    email: async (args) => {
      call = args;
      return { outcome: "sent", id: "test-email-id" };
    },
  });
  try {
    await worker.processOutreachWorker();
    const eventKey = `${fixture.campaign.id}:appointment:${fixture.appointment.id}`;
    const delivery = await findDelivery(eventKey);
    assert.equal(delivery.status, "sent");
    assert.equal(delivery.providerMessageId, "test-email-id");
    assert.equal(call.idempotencyKey, eventKey);
    assert.match(call.html, /Unsubscribe from marketing emails/);
  } finally {
    restore();
  }
});

test("inbound replies link only to the most recent recent campaign SMS", async () => {
  const linked = await createFixture();
  const linkedDeliveryKey = `${linked.campaign.id}:appointment:${linked.appointment.id}`;
  const [linkedDelivery] = await db.insert(schema.outreachDeliveriesTable).values({
    campaignId: linked.campaign.id,
    customerId: linked.customer.id,
    vehicleId: linked.vehicle.id,
    sourceType: "appointment",
    sourceId: linked.appointment.id,
    eventKey: linkedDeliveryKey,
    channel: "sms",
    status: "sent",
    scheduledAt: new Date(Date.now() - 5 * 60_000),
    sentAt: new Date(Date.now() - 5 * 60_000),
    bodySnapshot: "Hello Test Customer",
  }).returning();
  await db.insert(schema.messagesTable).values({
    customerId: linked.customer.id,
    outreachDeliveryId: linkedDelivery.id,
    direction: "outbound",
    channel: "sms",
    body: "Hello Test Customer",
    status: "sent",
    createdAt: new Date(Date.now() - 5 * 60_000),
  });

  const reply = await sendInboundSms(linked.customer.phone, "SMtest-response-linked");
  assert.equal(reply.status, 200);
  assert.equal(reply.body, "<Response/>");
  const [attributed] = await db.select().from(schema.outreachDeliveriesTable)
    .where(eq(schema.outreachDeliveriesTable.id, linkedDelivery.id));
  assert.equal(attributed.attributionStatus, "response");
  assert.ok(attributed.responseMessageId);

  const unrelated = await createFixture({ phone: "+15555550224" });
  const [unrelatedDelivery] = await db.insert(schema.outreachDeliveriesTable).values({
    campaignId: unrelated.campaign.id,
    customerId: unrelated.customer.id,
    vehicleId: unrelated.vehicle.id,
    sourceType: "appointment",
    sourceId: unrelated.appointment.id,
    eventKey: `${unrelated.campaign.id}:appointment:${unrelated.appointment.id}`,
    channel: "sms",
    status: "sent",
    scheduledAt: new Date(Date.now() - 5 * 60_000),
    sentAt: new Date(Date.now() - 5 * 60_000),
    bodySnapshot: "Hello Test Customer",
  }).returning();
  await db.insert(schema.messagesTable).values([
    {
      customerId: unrelated.customer.id,
      outreachDeliveryId: unrelatedDelivery.id,
      direction: "outbound",
      channel: "sms",
      body: "Older campaign note",
      status: "sent",
      createdAt: new Date(Date.now() - 2 * 60_000),
    },
    {
      customerId: unrelated.customer.id,
      direction: "outbound",
      channel: "sms",
      body: "Newer manual note",
      status: "sent",
      createdAt: new Date(Date.now() - 1_000),
    },
  ]);
  const unrelatedReply = await sendInboundSms(unrelated.customer.phone, "SMtest-response-unlinked");
  assert.equal(unrelatedReply.status, 200);
  const [notAttributed] = await db.select().from(schema.outreachDeliveriesTable)
    .where(eq(schema.outreachDeliveriesTable.id, unrelatedDelivery.id));
  assert.equal(notAttributed.attributionStatus, "unknown");
  assert.equal(notAttributed.responseMessageId, null);
});

test("a staff customer edit cannot reverse a STOP opt-out or record SMS consent", async () => {
  const fixture = await createFixture();
  await applyOptOutKeyword(fixture.customer.id, "STOP");

  const customerEdit = {
    firstName: fixture.customer.firstName,
    lastName: fixture.customer.lastName,
    email: fixture.customer.email,
    phone: fixture.customer.phone,
    smsOptOut: "false",
    smsMarketingConsent: true,
    smsMarketingConsentSource: "staff edit",
  };
  const optOutReset = await updateCustomer(fixture.customer.id, customerEdit);
  assert.equal(optOutReset.status, 409);
  const consentReset = await updateCustomer(fixture.customer.id, {
    ...customerEdit,
    smsOptOut: "true",
  });
  assert.equal(consentReset.status, 409);

  const [customer] = await db.select().from(schema.customersTable)
    .where(eq(schema.customersTable.id, fixture.customer.id));
  assert.equal(customer.smsOptOut, "true");
  assert.equal(customer.smsMarketingConsent, false);
  assert.equal(customer.smsMarketingOptOutSource, "SMS STOP keyword");
});
