import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { attemptAppointmentEmail } from "../src/lib/appointment-email.js";
import { AppointmentCapacityError, lockAndAssertAppointmentCapacity } from "../src/lib/appointment-capacity.js";
import {
  isSlotWithinPolicy,
  wallClockToInstant,
  type Weekday,
} from "../src/lib/booking-time.js";

let tempDirectory: string;
let dataDirectory: string;
let socketDirectory: string;
let pgPort: number;
let postgresStarted = false;
let pool: Pool;
let orm: ReturnType<typeof drizzle>;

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

const hours = Object.fromEntries(
  (["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as Weekday[])
    .map((day) => [day, day === "sunday" ? [{ start: "01:00", end: "04:00" }] : []]),
) as Record<Weekday, Array<{ start: string; end: string }>>;

before(async () => {
  tempDirectory = mkdtempSync(path.join(os.tmpdir(), "appointment-booking-test-"));
  dataDirectory = path.join(tempDirectory, "data");
  socketDirectory = path.join(tempDirectory, "socket");
  mkdirSync(socketDirectory);
  pgPort = await allocatePort();
  execFileSync("initdb", [
    "-D", dataDirectory, "--auth=trust", "--username=postgres", "--no-instructions",
  ]);
  execFileSync("pg_ctl", [
    "-D", dataDirectory,
    "-l", path.join(tempDirectory, "postgres.log"),
    "-o", `-h 127.0.0.1 -p ${pgPort} -k ${socketDirectory}`,
    "-w", "-t", "20", "start",
  ]);
  postgresStarted = true;
  pool = new Pool({ connectionString: `postgresql://postgres@127.0.0.1:${pgPort}/postgres`, max: 5 });
  orm = drizzle(pool);
  await pool.query(`
    CREATE TABLE appointment_resources (
      id integer PRIMARY KEY,
      capacity integer NOT NULL,
      active boolean NOT NULL
    );
    CREATE TABLE appointments (
      id serial PRIMARY KEY,
      status text NOT NULL,
      scheduled_at timestamp NOT NULL,
      estimated_duration integer,
      booking_resource_id integer
    );
    CREATE TABLE appointment_booking_holds (
      id serial PRIMARY KEY,
      resource_id integer NOT NULL,
      scheduled_at timestamptz NOT NULL,
      duration_minutes integer NOT NULL,
      expires_at timestamptz NOT NULL
    );
    INSERT INTO appointment_resources (id, capacity, active) VALUES (1, 1, true);
  `);
});

after(async () => {
  if (pool) await pool.end();
  if (postgresStarted) {
    execFileSync("pg_ctl", ["-D", dataDirectory, "-m", "immediate", "-w", "stop"]);
  }
  if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
});

test("shop-local wall times handle spring gaps and fall-back ambiguity", () => {
  assert.equal(wallClockToInstant("2026-03-08", "02:30", "America/New_York"), null);
  assert.equal(
    wallClockToInstant("2026-11-01", "01:30", "America/New_York")?.toISOString(),
    "2026-11-01T05:30:00.000Z",
  );
});

test("slot policy enforces shop hours, lead time, holidays, and local dates across DST", () => {
  const settings = {
    timeZone: "America/New_York",
    workingHours: hours,
    holidays: ["2026-03-08"],
    minimumLeadMinutes: 0,
    maximumDaysAhead: 60,
    slotIntervalMinutes: 30,
  };
  const now = new Date("2026-03-07T20:00:00.000Z");
  assert.equal(isSlotWithinPolicy({
    startsAt: new Date("2026-03-08T07:00:00.000Z"),
    durationMinutes: 30,
    settings,
    now,
  }), false);

  const nonHolidaySettings = { ...settings, holidays: [] };
  assert.equal(isSlotWithinPolicy({
    startsAt: new Date("2026-03-08T07:00:00.000Z"),
    durationMinutes: 30,
    settings: nonHolidaySettings,
    now,
  }), true);
  assert.equal(isSlotWithinPolicy({
    startsAt: new Date("2026-03-08T06:45:00.000Z"),
    durationMinutes: 30,
    settings: nonHolidaySettings,
    now,
  }), false);
  assert.equal(isSlotWithinPolicy({
    startsAt: new Date("2026-03-08T07:00:00.000Z"),
    durationMinutes: 30,
    settings: { ...nonHolidaySettings, minimumLeadMinutes: 120 },
    now: new Date("2026-03-08T06:00:00.000Z"),
  }), false);
});

test("booking notification failures are reported without throwing", async () => {
  const vars = { customerName: "Test customer" };
  assert.equal(await attemptAppointmentEmail(async () => ({ ok: true }), "created", "test@example.com", vars), true);
  assert.equal(await attemptAppointmentEmail(async () => ({ ok: false }), "created", "test@example.com", vars), false);
  assert.equal(await attemptAppointmentEmail(async () => { throw new Error("provider unavailable"); }, "created", "test@example.com", vars), false);
});

test("simultaneous holds cannot claim the last capacity unit", async () => {
  const startsAt = new Date("2026-12-20T15:00:00.000Z");
  const schedule = async () => orm.transaction(async (tx) => {
    await lockAndAssertAppointmentCapacity(tx, {
      resourceId: 1,
      startsAt,
      durationMinutes: 60,
      timeZone: "America/New_York",
    });
    await tx.execute(sql`
      INSERT INTO appointments (status, scheduled_at, estimated_duration, booking_resource_id)
      VALUES ('pending', ${startsAt}, 60, 1)
    `);
  });
  const results = await Promise.allSettled([schedule(), schedule()]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.equal(rejected?.status, "rejected");
  if (rejected?.status === "rejected") assert.ok(rejected.reason instanceof AppointmentCapacityError);
});

test("expired holds and cancelled appointments do not block; active holds and legacy appointments do", async () => {
  const startsAt = new Date("2026-12-21T16:00:00.000Z");
  await pool.query("DELETE FROM appointments");
  await pool.query("DELETE FROM appointment_booking_holds");
  await pool.query(
    `INSERT INTO appointment_booking_holds (resource_id, scheduled_at, duration_minutes, expires_at)
     VALUES (1, $1, 60, now() - interval '1 minute')`,
    [startsAt],
  );
  await pool.query(
    `INSERT INTO appointments (status, scheduled_at, estimated_duration, booking_resource_id)
     VALUES ('cancelled', $1, 60, 1)`,
    [startsAt],
  );
  await orm.transaction((tx) => lockAndAssertAppointmentCapacity(tx, {
    resourceId: 1, startsAt, durationMinutes: 60, timeZone: "America/New_York",
  }));

  await pool.query(
    `INSERT INTO appointment_booking_holds (resource_id, scheduled_at, duration_minutes, expires_at)
     VALUES (1, $1, 60, now() + interval '5 minutes')`,
    [startsAt],
  );
  await assert.rejects(
    orm.transaction((tx) => lockAndAssertAppointmentCapacity(tx, {
      resourceId: 1, startsAt, durationMinutes: 60, timeZone: "America/New_York",
    })),
    AppointmentCapacityError,
  );

  await pool.query("DELETE FROM appointment_booking_holds");
  await pool.query(
    `INSERT INTO appointments (status, scheduled_at, estimated_duration, booking_resource_id)
     VALUES ('scheduled', $1, 60, NULL)`,
    [startsAt],
  );
  await assert.rejects(
    orm.transaction((tx) => lockAndAssertAppointmentCapacity(tx, {
      resourceId: 1, startsAt, durationMinutes: 60, timeZone: "America/New_York",
    })),
    AppointmentCapacityError,
    "unassigned legacy/manual appointments conservatively consume resource capacity",
  );
});
