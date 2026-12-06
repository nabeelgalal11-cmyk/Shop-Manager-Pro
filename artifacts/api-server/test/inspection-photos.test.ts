import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { once } from "node:events";
import { Readable } from "node:stream";
import { createInspectionPhotoHandlers, photoType } from "../src/routes/inspection-photos.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=", "base64");

test("photo bytes are restricted to browser-safe raster formats, not claimed MIME or extension", () => {
  assert.equal(photoType(png), "image/png");
  assert.equal(photoType(Buffer.from("<svg onload='alert(1)'/>")), null);
  assert.equal(photoType(Buffer.from("<html>not a photo</html>")), null);
  assert.equal(photoType(Buffer.alloc(0)), null);
});

test("new drafts upload, reload privately and use token-scoped photos without touching real storage or DB", async () => {
  let configured = true;
  let failUpload = false;
  let failSave = false;
  let uploads = 0;
  let removed = 0;
  let saved: any;
  const handlers = createInspectionPhotoHandlers({
    configured: () => configured,
    upload: async opts => {
      uploads++;
      assert.equal(opts.mimeType, "image/png");
      assert.equal(opts.ownerType, "inspection_photo");
      assert.equal(opts.ownerId, 7, "upload uses staff identity rather than trusting form fields");
      if (failUpload) throw new Error("unreachable");
      return { storagePath: "owners/inspection_photo/7/photo.png" };
    },
    remove: async () => { removed++; },
    open: async path => {
      assert.equal(path, "owners/inspection_photo/7/photo.png");
      return { stream: Readable.from(png), cleanup: async () => {} };
    },
    save: async values => {
      if (failSave) throw new Error("insert failed");
      saved = { ...values, id: 42, notes: null, createdAt: new Date() };
      return saved;
    },
    find: async id => id === 42 ? saved : undefined,
    inspection: async token => token === "valid-token"
      ? { items: [{ photos: ["/inspection-photos/42"] }] } : undefined,
  });
  const app = express();
  app.use((req, _res, next) => {
    if (req.headers["x-test-user"] === "admin") (req as any).user = { id: 7, roles: ["admin"] };
    next();
  });
  app.get("/public/:token/photo/:photoPath", handlers.publicPhoto);
  app.use(handlers.staff);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function upload(bytes = png, user = true, extraField = false) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "fake-name.jpg");
    if (extraField) form.append("ownerId", "12345");
    return fetch(`${base}/storage/inspection-photos`, { method: "POST", body: form, headers: user ? { "x-test-user": "admin" } : {} });
  }
  const publicPhoto = (token: string, path: string) => fetch(`${base}/public/${token}/photo/${encodeURIComponent(path)}`);
  try {
    assert.equal((await upload(png, false)).status, 401);
    assert.equal((await upload(Buffer.from("<svg/>"))).status, 400);
    assert.equal((await upload(png, true, true)).status, 400);
    assert.equal(uploads, 0);
    configured = false;
    assert.equal((await upload()).status, 503);
    configured = true;
    assert.equal((await upload(Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413);
    const result = await upload();
    assert.equal(result.status, 201);
    assert.deepEqual(await result.json(), { objectPath: "/inspection-photos/42" });
    assert.equal(saved.mimeType, "image/png", "MIME detected from bytes despite false browser header");
    assert.equal((await fetch(`${base}/storage/inspection-photos/42`)).status, 401);
    const reload = await fetch(`${base}/storage/inspection-photos/42`, { headers: { "x-test-user": "admin" } });
    assert.equal(reload.status, 200);
    assert.equal(reload.headers.get("content-type"), "image/png");
    assert.equal(reload.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await reload.arrayBuffer()), png);
    assert.equal((await publicPhoto("wrong-token", "/inspection-photos/42")).status, 404);
    assert.equal((await publicPhoto("valid-token", "/inspection-photos/99")).status, 404);
    assert.equal((await publicPhoto("valid-token", "/../private-file")).status, 404);
    assert.equal((await publicPhoto("valid-token", "/inspection-photos/42")).status, 200);
    failUpload = true;
    assert.equal((await upload()).status, 503);
    assert.equal(saved.id, 42, "failure does not remove earlier photos");
    failUpload = false;
    failSave = true;
    assert.equal((await upload()).status, 503);
    assert.equal(removed, 1, "storage object cleaned up if metadata persistence fails");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
