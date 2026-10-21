import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { logger } from "../src/lib/logger.js";
import backupsRouter from "../src/routes/backups.js";

const validArchive = Buffer.from("PGDMP test archive with complete data blocks");
const restoreDatabaseUrl =
  "postgresql://restore-user:fake-password@restore-test.neon.tech/restore_db?sslmode=require";
const applicationDatabaseUrl =
  "postgresql://app-user:fake-password@shop-main.neon.tech/shop_db?sslmode=require";

interface RequestOptions {
  body?: Buffer;
  contentLengthOverride?: number;
}

async function requestAsRole(
  path: string,
  env: Record<string, string | undefined>,
  role: string | null,
  headers: Record<string, string> = {},
  options: RequestOptions = {},
) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const app = express();
  app.use((req, _res, next) => {
    if (role !== null) {
      (req as typeof req & { user?: { id: number; username: string; firstName: string; lastName: string; email: null; role: string; roles: string[]; active: boolean } }).user = {
        id: 1,
        username: `restore-test-${role}`,
        firstName: "Restore",
        lastName: "Test",
        email: null,
        role,
        roles: [role],
        active: true,
      };
    }
    if (options.contentLengthOverride !== undefined) {
      req.headers["content-length"] = String(options.contentLengthOverride);
    }
    next();
  });
  app.use("/api/backups", backupsRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers,
      body: options.body,
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function createMockPgRestore(options: {
  failDuringApply?: boolean;
  timeoutDuringValidation?: boolean;
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "915motors-test-pg-restore-"));
  const executablePath = path.join(directory, "pg_restore");
  const logPath = path.join(directory, "calls.log");
  const databaseStatePath = path.join(directory, "database-state.txt");
  const script = `#!${process.execPath}
import fs from "node:fs";

const args = process.argv.slice(2);
fs.appendFileSync(process.env.PGRESTORE_TEST_LOG, JSON.stringify({
  args,
  host: process.env.PGHOST,
  database: process.env.PGDATABASE,
}) + "\\n");
const archivePath = args.at(-1);

if (args.includes("--list")) {
  process.stdout.write("Archive TOC fixture entry\\n");
  process.exit(0);
}

const fileOptionIndex = args.findIndex((arg) => arg === "--file" || arg.startsWith("--file="));
if (fileOptionIndex !== -1) {
  const outputPath = args[fileOptionIndex] === "--file"
    ? args[fileOptionIndex + 1]
    : args[fileOptionIndex].slice("--file=".length);
  if (outputPath !== "/dev/null") process.exit(2);
  if (process.env.PGRESTORE_TEST_TIMEOUT_VALIDATION === "true") {
    await new Promise(resolve => setTimeout(resolve, 10_000));
  }
  const archive = fs.readFileSync(archivePath);
  if (!archive.equals(Buffer.from(process.env.PGRESTORE_TEST_VALID_ARCHIVE))) {
    console.error("Archive data failed validation");
    process.exit(1);
  }
  process.exit(0);
}

if (args.includes("--dbname")) {
  fs.writeFileSync(process.env.PGRESTORE_TEST_DATABASE_STATE, "modified");
  if (process.env.PGRESTORE_TEST_FAIL_DURING_APPLY === "true") {
    console.error("Simulated restore failure after modifying the database");
    process.exit(1);
  }
  process.exit(0);
}

process.exit(2);
`;
  await writeFile(executablePath, script, { mode: 0o700 });
  await chmod(executablePath, 0o700);
  await writeFile(logPath, "");
  await writeFile(databaseStatePath, "unchanged");
  return {
    directory,
    executablePath,
    logPath,
    databaseStatePath,
    failDuringApply: options.failDuringApply ?? false,
    timeoutDuringValidation: options.timeoutDuringValidation ?? false,
  };
}

function mockRestoreEnvironment(mock: Awaited<ReturnType<typeof createMockPgRestore>>) {
  return {
    ...safeDevelopmentEnvironment,
    PATH: `${path.dirname(mock.executablePath)}${path.delimiter}${process.env.PATH ?? ""}`,
    PGRESTORE_TEST_LOG: mock.logPath,
    PGRESTORE_TEST_DATABASE_STATE: mock.databaseStatePath,
    PGRESTORE_TEST_VALID_ARCHIVE: validArchive.toString(),
    PGRESTORE_TEST_FAIL_DURING_APPLY: String(mock.failDuringApply),
    PGRESTORE_TEST_TIMEOUT_VALIDATION: String(mock.timeoutDuringValidation),
    PG_RESTORE_TIMEOUT_MS: mock.timeoutDuringValidation ? "1000" : undefined,
  };
}

interface MockPgRestoreCall {
  args: string[];
  host: string;
  database: string;
}

async function readRestoreCalls(logPath: string): Promise<MockPgRestoreCall[]> {
  const log = await readFile(logPath, "utf8");
  return log.trim()
    ? log.trim().split("\n").map((line) => JSON.parse(line) as MockPgRestoreCall)
    : [];
}

const restoreHeaders = {
  "content-type": "application/octet-stream",
  "x-backup-filename": "fixture.dump",
  "x-restore-confirmation": "RESTORE DEVELOPMENT DATABASE",
};

const safeDevelopmentEnvironment = {
  NODE_ENV: "development",
  RENDER: undefined,
  RENDER_SERVICE_ID: undefined,
  DATABASE_URL: applicationDatabaseUrl,
  DEVELOPMENT_RESTORE_DATABASE_URL: restoreDatabaseUrl,
  DEVELOPMENT_RESTORE_TARGET: "restore-test.neon.tech/restore_db",
};

test("restore route rejects production and Render environments before upload", async () => {
  const production = await requestAsRole(
    "/api/backups/development/restore",
    { ...safeDevelopmentEnvironment, NODE_ENV: "production" },
    "admin",
  );
  assert.equal(production.status, 403);

  const render = await requestAsRole(
    "/api/backups/development/restore",
    { ...safeDevelopmentEnvironment, RENDER_SERVICE_ID: "srv-test" },
    "admin",
  );
  assert.equal(render.status, 403);
});

test("restore route rejects unauthenticated and non-admin uploads before processing the archive", async () => {
  const mock = await createMockPgRestore();
  try {
    for (const [role, expectedStatus] of [
      [null, 401],
      ["sales", 403],
    ] as const) {
      const response = await requestAsRole(
        "/api/backups/development/restore",
        mockRestoreEnvironment(mock),
        role,
        restoreHeaders,
        { body: validArchive },
      );
      assert.equal(response.status, expectedStatus);
    }

    assert.equal(await readFile(mock.databaseStatePath, "utf8"), "unchanged");
    assert.equal(await readFile(mock.logPath, "utf8"), "");
  } finally {
    await rm(mock.directory, { recursive: true, force: true });
  }
});

test("admin restore succeeds only against the dedicated development restore database", async () => {
  const mock = await createMockPgRestore();
  try {
    const response = await requestAsRole(
      "/api/backups/development/restore",
      mockRestoreEnvironment(mock),
      "admin",
      restoreHeaders,
      { body: validArchive },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      target: { host: "restore-test.neon.tech", database: "restore_db" },
      fileName: "fixture.dump",
    });
    assert.equal(await readFile(mock.databaseStatePath, "utf8"), "modified");

    const calls = await readRestoreCalls(mock.logPath);
    const applyCalls = calls.filter((call) => call.args.includes("--clean"));
    assert.equal(applyCalls.length, 1);
    assert.deepEqual(applyCalls[0], {
      args: [
        "--clean",
        "--if-exists",
        "--no-owner",
        "--no-acl",
        "--exit-on-error",
        "--dbname",
        "restore_db",
        applyCalls[0].args.at(-1),
      ],
      host: "restore-test.neon.tech",
      database: "restore_db",
    });
    assert.ok(applyCalls[0].args.at(-1)?.endsWith(".dump"));
    assert.ok(calls.length >= 3, "expected archive listing, full validation, and database apply");
    assert.ok(calls.every((call) => call.host === "restore-test.neon.tech"));
    assert.ok(calls.every((call) => call.database === "restore_db"));
    assert.ok(calls.every((call) => !call.args.includes("shop_db")));
  } finally {
    await rm(mock.directory, { recursive: true, force: true });
  }
});

test("restore route requires the exact confirmation text before accepting an upload", async () => {
  const response = await requestAsRole(
    "/api/backups/development/restore",
    safeDevelopmentEnvironment,
    "admin",
    {
      "content-type": "application/octet-stream",
      "x-backup-filename": "fixture.dump",
      "x-restore-confirmation": "RESTORE PRODUCTION DATABASE",
    },
  );

  assert.equal(response.status, 400);
  const body = await response.json() as { error: string };
  assert.match(body.error, /RESTORE DEVELOPMENT DATABASE/);
});

test("no production restore route is exposed", async () => {
  const response = await requestAsRole(
    "/api/backups/production/restore",
    safeDevelopmentEnvironment,
    "admin",
  );
  assert.equal(response.status, 404);
});

test("restore rejects corrupt and truncated archives before applying objects", async (t) => {
  const mock = await createMockPgRestore();
  try {
    const corruptArchive = Buffer.from(validArchive);
    corruptArchive[corruptArchive.length - 1] ^= 0xff;
    const truncatedArchive = validArchive.subarray(0, validArchive.length - 8);

    for (const [name, archive] of [
      ["corrupt", corruptArchive],
      ["truncated", truncatedArchive],
    ] as const) {
      await t.test(`${name} archive leaves the test database unchanged`, async () => {
        await writeFile(mock.logPath, "");
        await writeFile(mock.databaseStatePath, "unchanged");
        const response = await requestAsRole(
          "/api/backups/development/restore",
          mockRestoreEnvironment(mock),
          "admin",
          restoreHeaders,
          { body: archive },
        );

        assert.equal(response.status, 400);
        const body = await response.json() as { error: string };
        assert.match(body.error, /valid PostgreSQL archive/);
        assert.equal(await readFile(mock.databaseStatePath, "utf8"), "unchanged");

        const calls = await readRestoreCalls(mock.logPath);
        assert.ok(calls.some((call) => call.args.includes("--list")));
        assert.ok(calls.some((call) => call.args.includes("--file=/dev/null")));
        assert.ok(calls.every((call) => !call.args.includes("--dbname")));
      });
    }
  } finally {
    await rm(mock.directory, { recursive: true, force: true });
  }
});

test("restore times out during full validation, removes the upload, and never applies to the database", async () => {
  const mock = await createMockPgRestore({ timeoutDuringValidation: true });
  const existingRestoreDirectories = new Set(
    (await readdir(tmpdir())).filter((name) => name.startsWith("915motors-restore-")),
  );

  try {
    const response = await requestAsRole(
      "/api/backups/development/restore",
      mockRestoreEnvironment(mock),
      "admin",
      restoreHeaders,
      { body: validArchive },
    );

    assert.equal(response.status, 504);
    const body = await response.json() as { error: string };
    assert.match(body.error, /timed out before the restore began/);
    assert.match(body.error, /database was not changed/);
    assert.equal(await readFile(mock.databaseStatePath, "utf8"), "unchanged");

    const calls = await readRestoreCalls(mock.logPath);
    assert.ok(calls.some((call) => call.args.includes("--list")));
    assert.ok(calls.some((call) => call.args.includes("--file=/dev/null")));
    assert.ok(calls.every((call) => !call.args.includes("--dbname")));

    const remainingRestoreDirectories = (await readdir(tmpdir()))
      .filter((name) => name.startsWith("915motors-restore-") && !existingRestoreDirectories.has(name));
    assert.deepEqual(remainingRestoreDirectories, []);
  } finally {
    await rm(mock.directory, { recursive: true, force: true });
  }
});

test("restore warns and records failure when pg_restore fails after changing the test database", async () => {
  const mock = await createMockPgRestore({ failDuringApply: true });
  const loggerWithReplaceableError = logger as unknown as {
    error: (details: unknown, message: string) => void;
  };
  const originalLoggerError = loggerWithReplaceableError.error;
  const restoreFailures: Array<{ details: unknown; message: string }> = [];
  loggerWithReplaceableError.error = (details, message) => {
    if (message === "Development database restore failed") {
      restoreFailures.push({ details, message });
    }
    originalLoggerError.call(logger, details, message);
  };

  try {
    const response = await requestAsRole(
      "/api/backups/development/restore",
      mockRestoreEnvironment(mock),
      "admin",
      restoreHeaders,
      { body: validArchive },
    );

    assert.equal(response.status, 400);
    const body = await response.json() as { error: string };
    assert.match(body.error, /development database may have been partially changed/);
    assert.equal(await readFile(mock.databaseStatePath, "utf8"), "modified");

    const calls = await readRestoreCalls(mock.logPath);
    assert.ok(calls.some((call) => call.args.includes("--list")));
    assert.ok(calls.some((call) => call.args.includes("--file=/dev/null")));
    assert.ok(calls.some((call) => call.args.includes("--dbname")));
    assert.equal(restoreFailures.length, 1);
    assert.equal(restoreFailures[0].message, "Development database restore failed");
    assert.match(
      String((restoreFailures[0].details as { err?: unknown }).err),
      /pg_restore exited with code 1: Simulated restore failure after modifying the database/,
    );
  } finally {
    loggerWithReplaceableError.error = originalLoggerError;
    await rm(mock.directory, { recursive: true, force: true });
  }
});

test("restore rejects a Content-Length mismatch without running pg_restore", async () => {
  const mock = await createMockPgRestore();
  try {
    const response = await requestAsRole(
      "/api/backups/development/restore",
      mockRestoreEnvironment(mock),
      "admin",
      restoreHeaders,
      {
        body: validArchive,
        contentLengthOverride: validArchive.length + 1,
      },
    );

    assert.equal(response.status, 400);
    const body = await response.json() as { error: string };
    assert.match(body.error, /did not match Content-Length/);
    assert.equal(await readFile(mock.databaseStatePath, "utf8"), "unchanged");
    assert.equal(await readFile(mock.logPath, "utf8"), "");
  } finally {
    await rm(mock.directory, { recursive: true, force: true });
  }
});