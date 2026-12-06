import { Router, type IRouter, type Request, type Response, type RequestHandler } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { db, attachmentsTable, inspectionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { getUser, requirePermission } from "../lib/auth.js";
import { getPermissionsForRoles, hasPermission } from "../lib/permissions.js";
import * as storage from "../lib/hostgatorStorage.js";
import { ObjectStorageService } from "../lib/objectStorage.js";
import { Readable } from "node:stream";

const OWNER = "inspection_photo";
const LIMIT = 20 * 1024 * 1024;
const photoPattern = /^\/inspection-photos\/([1-9]\d*)$/;

// Inspect bytes rather than trusting the filename or browser MIME header.
export function photoType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: LIMIT, files: 1, fields: 0 } }).single("file");

const defaults = {
  configured: storage.isConfigured,
  upload: storage.uploadBuffer,
  remove: storage.deleteFile,
  open: storage.downloadStream,
  save: async (values: typeof attachmentsTable.$inferInsert) => {
    const [row] = await db.insert(attachmentsTable).values(values).returning();
    return row;
  },
  find: async (id: number) => {
    const [row] = await db.select().from(attachmentsTable).where(and(eq(attachmentsTable.id, id), eq(attachmentsTable.ownerType, OWNER)));
    return row;
  },
  inspection: async (token: string) => {
    const [row] = await db.select({ items: inspectionsTable.items }).from(inspectionsTable).where(eq(inspectionsTable.publicToken, token));
    return row;
  },
};

export function createInspectionPhotoHandlers(deps = defaults): { staff: IRouter; publicPhoto: RequestHandler } {
  async function serve(path: string, res: Response): Promise<void> {
    const match = photoPattern.exec(path);
    if (!match || !Number.isSafeInteger(Number(match[1]))) {
      res.status(404).json({ error: "Photo not found" }); return;
    }
    const row = await deps.find(Number(match[1]));
    if (!row || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(row.mimeType)) {
      res.status(404).json({ error: "Photo not found" }); return;
    }
    const { stream, cleanup } = await deps.open(row.storagePath);
    res.setHeader("Content-Type", row.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.once("close", () => { stream.destroy(); void cleanup(); });
    stream.on("error", () => { res.destroy(); });
    stream.pipe(res);
  }

  const staff = Router();
  staff.post("/storage/inspection-photos", async (req, res, next): Promise<void> => {
    const user = getUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required" }); return; }
    const permissions = user.roles.includes("admin") ? null : await getPermissionsForRoles(user.roles);
    if (permissions && !hasPermission(permissions, "inspections", "create") && !hasPermission(permissions, "inspections", "edit")) {
      res.status(403).json({ error: "Inspection creation or editing permission required" }); return;
    }
    if (!deps.configured()) {
      res.status(503).json({ error: "Shop photo storage is not configured. Check the existing HostGator storage settings on Render." }); return;
    }
    next();
  }, (req, res) => {
    receive(req, res, async (error) => {
      if (error) {
        res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "Photo must be 20 MB or smaller." : "Choose one photo at a time." }); return;
      }
      const file = req.file;
      const mimeType = file && photoType(file.buffer);
      if (!file || !mimeType) {
        res.status(400).json({ error: "Choose a JPG, PNG, WebP or GIF photo. Export HEIC/HEIF photos as JPG first." }); return;
      }
      let uploadedPath: string | undefined;
      try {
        const extension = mimeType.split("/")[1];
        const fileName = `${randomUUID()}.${extension}`;
        const result = await deps.upload({ ownerType: OWNER, ownerId: getUser(req)!.id, originalName: fileName, buffer: file.buffer, mimeType });
        uploadedPath = result.storagePath;
        const row = await deps.save({ ownerType: OWNER, ownerId: getUser(req)!.id, fileName, mimeType, size: file.size, storagePath: uploadedPath, uploadedById: getUser(req)!.id });
        res.status(201).json({ objectPath: `/inspection-photos/${row.id}` });
      } catch (err) {
        req.log?.error({ err }, "Inspection photo upload failed");
        if (uploadedPath) await deps.remove(uploadedPath).catch(() => {});
        res.status(503).json({ error: "Photo upload failed. Check the shop storage connection and try again. Your other photos have been kept." });
      }
    });
  });
  staff.get("/storage/inspection-photos/:id", requirePermission("inspections", "view"), async (req, res) => {
    try { await serve(`/inspection-photos/${req.params.id}`, res); }
    catch (err) { req.log?.error({ err }, "Inspection photo download failed"); if (!res.headersSent) res.status(503).json({ error: "Photo storage unavailable" }); }
  });
  const publicPhoto = async (req: Request, res: Response): Promise<void> => {
    // A bearer token may access only paths actually saved on its own inspection.
    const path = typeof req.params.photoPath === "string" ? req.params.photoPath
      : typeof req.query.p === "string" ? req.query.p : "";
    try {
      const inspection = await deps.inspection(String(req.params.token));
      const items = Array.isArray(inspection?.items) ? inspection.items : [];
      if (!path || !items.some((item: any) => Array.isArray(item.photos) && item.photos.includes(path))) {
        res.status(404).json({ error: "Inspection photo not found" }); return;
      }
      if (photoPattern.test(path)) { await serve(path, res); return; }
      // Preserve existing Replit photo paths without rewriting or migrating them.
      if (!/^\/objects\/uploads\/[a-zA-Z0-9-]+$/.test(path)) {
        res.status(404).json({ error: "Inspection photo not found" }); return;
      }
      const legacy = new ObjectStorageService();
      const file = await legacy.getObjectEntityFile(path);
      const [metadata] = await file.getMetadata();
      if (!["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic", "image/heif", "image/bmp", "image/tiff"].includes(String(metadata.contentType))) {
        res.status(415).json({ error: "Unsupported photo type" }); return;
      }
      const response = await legacy.downloadObject(file);
      response.headers.forEach((value, key) => res.setHeader(key, value));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.status(response.status);
      if (response.body) {
        const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
        res.once("close", () => stream.destroy());
        stream.on("error", () => res.destroy());
        stream.pipe(res);
      } else res.end();
    } catch (err) {
      req.log?.error({ err }, "Public inspection photo download failed");
      if (!res.headersSent) res.status(503).json({ error: "Photo storage unavailable" });
    }
  };
  return { staff, publicPhoto };
}

export const inspectionPhotoHandlers = createInspectionPhotoHandlers();
