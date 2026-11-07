import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import express from "express";
import { pool } from "@workspace/db";
import { prepareManualProductionBackup } from "../src/lib/production-database-backup.js";
import backupsRouter from "../src/routes/backups.js";

const archiveBytes = Buffer.from("PGDMP manual production backup fixture");
const nativeFetch = globalThis.fetch;

async function fixture(options: { locked?: boolean; uploadFails?: boolean; corrupt?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "manual-backup-test-"));
  const callsPath = path.join(directory, "calls");
  const env: Record<string, string | undefined> = {
    NODE_ENV: "test", RENDER: "true", RENDER_SERVICE_ID: undefined,
    DATABASE_URL: "postgresql://fixture:fake@fixture.invalid/fixture?sslmode=require",
    BACKUP_UPLOAD_URL: "https://backups.915motorsusa.com/api/backups/upload",
    BACKUP_UPLOAD_TOKEN: "fixture-only-token".repeat(4),
    PATH: `${directory}:${process.env.PATH}`,
  };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const tool of ["pg_dump", "pg_restore"]) {
    const scriptPath = path.join(directory, tool);
    await writeFile(scriptPath, `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify({tool:${JSON.stringify(tool)},args:process.argv.slice(2)})+"\\n");
if (${JSON.stringify(tool)} === "pg_dump") process.stdout.write(${JSON.stringify(archiveBytes.toString())});
if (${Boolean(options.corrupt)} && process.argv.includes("--file=/dev/null")) process.exit(1);
`);
    await chmod(scriptPath, 0o700);
  }
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT id,")) return { rows: [{
        id: 1, production_backup_success_date: new Date().toISOString().slice(0, 10),
        // An older-date lock must still block a new manual snapshot.
        production_backup_lock_date: "2000-01-01",
        production_backup_lock_until: options.locked ? new Date(Date.now() + 60_000) : null,
      }] };
      return { rows: [] };
    },
    release: () => undefined,
  };
  const connectMock = mock.method(pool, "connect", async () => client);
  const queryMock = mock.method(pool, "query", async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    return { rows: [] };
  });
  let uploads = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("http://127.0.0.1:")) return nativeFetch(input, init);
    assert.equal(String(input), env.BACKUP_UPLOAD_URL);
    uploads++;
    const bytes = Buffer.from(await new Response(init?.body).arrayBuffer());
    assert.deepEqual(bytes, archiveBytes);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-backup-sha256"), createHash("sha256").update(bytes).digest("hex"));
    assert.match(headers.get("x-backup-filename") ?? "", /^915motors-production-\d{8}T\d{6}Z\.dump$/);
    assert.equal(headers.get("content-length"), String(bytes.length));
    return new Response("{}", { status: options.uploadFails ? 502 : 201 });
  });
  return {
    queries,
    uploads: () => uploads,
    calls: async () => (await readFile(callsPath, "utf8").catch(() => "")).trim(),
    async cleanup() {
      fetchMock.mock.restore();
      queryMock.mock.restore();
      connectMock.mock.restore();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("manual backups remain fresh after today's backup, validate all payloads, save to Drive, and remove temporary bytes", async () => {
  const f = await fixture();
  try {
    const archive = await prepareManualProductionBackup();
    assert.equal(archive.driveSaved, true);
    assert.deepEqual(await readFile(archive.filePath), archiveBytes);
    assert.equal(f.uploads(), 1);
    assert.match(await f.calls(), /--file=\/dev\/null/);
    assert.ok(f.queries.some(({ values }) => values?.[0] === true));
    await archive.cleanup();
    await assert.rejects(readFile(archive.filePath), { code: "ENOENT" });
  } finally { await f.cleanup(); }
});

test("a failed Drive upload preserves the downloadable archive and records failure", async () => {
  const f = await fixture({ uploadFails: true });
  try {
    const archive = await prepareManualProductionBackup();
    assert.equal(archive.driveSaved, false);
    assert.deepEqual(await readFile(archive.filePath), archiveBytes);
    assert.ok(f.queries.some(({ values }) => values?.[0] === false));
    await archive.cleanup();
  } finally { await f.cleanup(); }
});

test("an active backup lock blocks duplicates even when its date differs", async () => {
  const f = await fixture({ locked: true });
  try {
    await assert.rejects(prepareManualProductionBackup(), { status: 409 });
    assert.equal(await f.calls(), "");
    assert.equal(f.uploads(), 0);
  } finally { await f.cleanup(); }
});

test("a corrupt payload is never uploaded and the failed attempt releases its lock", async () => {
  const f = await fixture({ corrupt: true });
  const before = (await readdir(tmpdir())).filter((name) => name.startsWith("915motors-manual-production-"));
  try {
    await assert.rejects(prepareManualProductionBackup(), /pg_restore exited/);
    assert.equal(f.uploads(), 0);
    assert.ok(f.queries.some(({ values }) => values?.[0] === false));
    assert.deepEqual((await readdir(tmpdir())).filter((name) => name.startsWith("915motors-manual-production-")), before);
  } finally { await f.cleanup(); }
});

test("the Replit relay cannot dump its own primary database; incomplete Render configuration is rejected", async () => {
  const f = await fixture();
  try {
    delete process.env.RENDER;
    process.env.NODE_ENV = "production";
    await assert.rejects(prepareManualProductionBackup(), { status: 403 });
    process.env.RENDER = "true";
    delete process.env.BACKUP_UPLOAD_TOKEN;
    await assert.rejects(prepareManualProductionBackup(), { status: 503 });
    assert.equal(f.queries.length, 0);
    assert.equal(await f.calls(), "");
  } finally { await f.cleanup(); }
});

test("real backup route rejects guests and staff, then delivers the admin archive with explicit Drive outcome", async () => {
  const f = await fixture();
  const app = express();
  app.use((req, _res, next) => {
    const role = req.header("x-fixture-role");
    if (role) Object.assign(req, { user: { id: 1, roles: [role] } });
    next();
  });
  app.use("/api/backups", backupsRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/backups/production/manual`;
    assert.equal((await fetch(url, { method: "POST" })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers: { "x-fixture-role": "technician" } })).status, 403);
    assert.equal(f.uploads(), 0);
    const response = await fetch(url, { method: "POST", headers: { "x-fixture-role": "admin" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-backup-drive-status"), "saved");
    assert.match(response.headers.get("content-disposition") ?? "", /attachment; filename="915motors-production-/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), archiveBytes);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await f.cleanup();
  }
});
