import type { Request, Response } from "express";
import {
  ManualProductionBackupError,
  prepareManualProductionBackup,
} from "../lib/production-database-backup.js";
import { logger } from "../lib/logger.js";

export function createManualProductionBackupHandler(
  prepare = prepareManualProductionBackup,
) {
  return async function manualProductionBackup(_req: Request, res: Response): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const archive = await prepare();
      const cleanup = () => {
        void archive.cleanup().catch((error) => {
          logger.warn({ err: error }, "Could not remove temporary manual backup archive");
        });
      };
      if (res.destroyed) {
        cleanup();
        return;
      }
      res.setHeader("X-Backup-Drive-Status", archive.driveSaved ? "saved" : "failed");
      res.type("application/octet-stream");
      res.download(archive.filePath, archive.fileName, (error) => {
        cleanup();
        if (error) {
          logger.warn({ err: error.message }, "Manual backup download interrupted");
          if (!res.headersSent && !res.destroyed) {
            res.status(503).json({ error: "Download failed. Check Google Drive for the saved archive before retrying." });
          }
        }
      });
    } catch (error) {
      const status = error instanceof ManualProductionBackupError ? error.status : 503;
      if (status === 503) logger.error({ err: error instanceof Error ? error.message : "unknown error" }, "Manual production backup failed");
      if (!res.headersSent && !res.destroyed) {
        res.status(status).json({
          error: error instanceof ManualProductionBackupError
            ? error.message
            : "Could not create a production backup. Check production service logs.",
        });
      }
    }
  };
}
