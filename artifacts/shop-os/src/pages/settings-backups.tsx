import { useEffect, useState } from "react";
import type { ProductionBackupStatus } from "@workspace/api-client-react";
import { AlertTriangle, Database, Download, HardDriveUpload, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type BackupStatus = {
  enabled: boolean;
  reason?: string;
  environment?: string;
  target: { host: string; database: string } | null;
};

const RESTORE_CONFIRMATION = "RESTORE DEVELOPMENT DATABASE";

export default function SettingsBackups() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [productionStatus, setProductionStatus] = useState<ProductionBackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [archive, setArchive] = useState<File | null>(null);
  const [confirmationText, setConfirmationText] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [message, setMessage] = useState("");
  const [backingUp, setBackingUp] = useState(false);
  const [manualMessage, setManualMessage] = useState("");
  const [manualWarning, setManualWarning] = useState(false);
  const [manualDownload, setManualDownload] = useState<{ url: string; fileName: string } | null>(null);

  useEffect(() => () => {
    if (manualDownload) URL.revokeObjectURL(manualDownload.url);
  }, [manualDownload]);

  const manualBackup = async () => {
    if (backingUp || !productionStatus?.manualEnabled) return;
    setBackingUp(true);
    setManualMessage("");
    setManualWarning(false);
    setManualDownload(null);
    try {
      const response = await fetch("/api/backups/production/manual", { method: "POST" });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error ?? "Unable to create a manual production backup.");
      }
      if (!response.headers.get("content-type")?.includes("application/octet-stream")) {
        throw new Error("The server did not return a backup archive. The production update may not be deployed yet.");
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("The server returned an empty archive.");
      const disposition = response.headers.get("content-disposition") ?? "";
      const matchedName = disposition.match(/filename="?(915motors-production-\d{8}T\d{6}Z\.dump)"?/);
      const fileName = matchedName?.[1] ?? "915motors-production.dump";
      const url = URL.createObjectURL(blob);
      setManualDownload({ url, fileName });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      const saved = response.headers.get("X-Backup-Drive-Status") === "saved";
      setManualWarning(!saved);
      setManualMessage(saved
        ? "Backup saved to Google Drive. Your download has started; use the link below if your browser did not start it."
        : "Your backup is ready to download, but saving to Google Drive failed. Keep the downloaded file and check the production service logs.");
    } catch (error) {
      setManualWarning(true);
      setManualMessage(`${error instanceof Error ? error.message : "Unable to confirm backup completion."} If the connection was interrupted, check Google Drive before retrying.`);
    } finally {
      // Refresh both Render's attempt status and the newest Drive archive, including
      // when the request disconnected after a successful server-side upload.
      await fetch("/api/backups/production-status", { cache: "no-store" })
        .then(async (response) => { if (response.ok) setProductionStatus(await response.json()); })
        .catch(() => undefined);
      setBackingUp(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetch("/api/backups/development", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to check backup availability.");
        return await response.json() as BackupStatus;
      })
      .then((data) => { if (active) setStatus(data); })
      .catch((error: unknown) => {
        if (active) setMessage(error instanceof Error ? error.message : "Unable to check backup availability.");
      })
      .finally(() => { if (active) setLoading(false); });
    fetch("/api/backups/production-status", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Production backup status is unavailable.");
        return await response.json() as ProductionBackupStatus;
      })
      .then((data) => { if (active) setProductionStatus(data); })
      .catch(() => { if (active) setProductionStatus(null); });
    return () => { active = false; };
  }, []);

  const restore = async () => {
    if (!archive || !status?.enabled || !acknowledged || confirmationText !== RESTORE_CONFIRMATION) return;
    setRestoring(true);
    setMessage("");
    try {
      const response = await fetch("/api/backups/development/restore", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Backup-Filename": archive.name,
          "X-Restore-Confirmation": RESTORE_CONFIRMATION,
        },
        body: archive,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? "Restore failed.");
      setMessage(`Restore completed for ${result.target.database} on ${result.target.host}. Sign in again if restored staff accounts differ.`);
      setArchive(null);
      setConfirmationText("");
      setAcknowledged(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Restore failed.");
    } finally {
      setRestoring(false);
    }
  };

  const canRestore = Boolean(
    status?.enabled &&
    archive &&
    acknowledged &&
    confirmationText === RESTORE_CONFIRMATION &&
    !restoring,
  );

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6 md:p-8">
      <header className="flex items-start gap-4">
        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Database className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Database Backups</h1>
          <p className="mt-1 text-muted-foreground">
            Create production backups or safely test restores using a separate, explicitly allowlisted development endpoint.
          </p>
        </div>
      </header>

      {message && (
        <Alert variant={message.toLowerCase().includes("failed") || message.toLowerCase().includes("unable") ? "destructive" : "default"}>
          <AlertTitle>Backup status</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}

      {loading ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Checking the database environment…</CardContent></Card>
      ) : status?.enabled && status.target ? (
        <>
          <Alert>
            <ShieldCheck className="h-4 w-4" />
            <AlertTitle>Restore endpoint matches the allowlist</AlertTitle>
            <AlertDescription>
              Environment: <strong>{status.environment}</strong> · Host: <strong>{status.target.host}</strong> · Database: <strong>{status.target.database}</strong>
              <br />
              The app's primary endpoint, production mode, and Render databases are blocked. Confirm in Neon that this is a disposable test branch; the app cannot determine whether a Neon branch is production or test.
            </AlertDescription>
          </Alert>

          <Card>
            <CardHeader>
              <CardTitle>Download a backup</CardTitle>
              <CardDescription>
                Saves a verified PostgreSQL custom-format snapshot of the allowlisted endpoint to your device.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild>
                <a href="/api/backups/development/download">
                  <Download className="mr-2 h-4 w-4" />
                  Download development backup
                </a>
              </Button>
            </CardContent>
          </Card>

          <Card className="border-destructive/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-destructive" />
                Restore to development
              </CardTitle>
              <CardDescription>
                This replaces matching objects and data at the allowlisted endpoint shown above. Confirm that it is a disposable test branch before continuing. A failed restore may leave it partially changed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="database-archive">PostgreSQL custom-format backup (.dump)</Label>
                <Input
                  id="database-archive"
                  type="file"
                  accept=".dump,application/octet-stream"
                  onChange={(event) => setArchive(event.target.files?.[0] ?? null)}
                />
                {archive && <p className="text-xs text-muted-foreground">{archive.name} · {(archive.size / (1024 * 1024)).toFixed(1)} MB</p>}
              </div>
              <label className="flex items-start gap-3 text-sm leading-5">
                <Checkbox checked={acknowledged} onCheckedChange={(checked) => setAcknowledged(checked === true)} />
                <span>I verified this is a disposable development/test endpoint and understand the restore will replace existing objects.</span>
              </label>
              <div className="max-w-md space-y-2">
                <Label htmlFor="restore-confirmation">Type {RESTORE_CONFIRMATION} to continue</Label>
                <Input
                  id="restore-confirmation"
                  autoComplete="off"
                  value={confirmationText}
                  onChange={(event) => setConfirmationText(event.target.value)}
                />
              </div>
              <Button variant="destructive" disabled={!canRestore} onClick={restore}>
                <HardDriveUpload className="mr-2 h-4 w-4" />
                {restoring ? "Restoring development database…" : "Restore this backup"}
              </Button>
            </CardContent>
          </Card>
        </>
      ) : (
        <Alert variant="destructive">
          <ShieldCheck className="h-4 w-4" />
          <AlertTitle>Development backup tools are unavailable</AlertTitle>
          <AlertDescription>{status?.reason ?? "Could not verify a development database target."}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Manual production backup</CardTitle>
          <CardDescription>
            Create a fresh snapshot of the live database, save it to Google Drive, and download the same archive to your device. This does not restore or replace any data.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button className="max-w-full whitespace-normal" onClick={manualBackup} disabled={backingUp || !productionStatus?.manualEnabled}>
            <Download className="mr-2 h-4 w-4" />
            {backingUp ? "Creating backup and saving to Drive…" : "Back up now — Drive + download"}
          </Button>
          {backingUp && (
            <p role="status" className="text-sm text-muted-foreground">
              Keep this page open until the archive is ready. Larger databases may take a few minutes.
            </p>
          )}
          {!productionStatus?.manualEnabled && (
            <p className="text-sm text-muted-foreground">
              Available to admins on the Render production app when its backup configuration is ready.
            </p>
          )}
          {manualMessage && (
            <Alert variant={manualWarning ? "destructive" : "default"}>
              <AlertTitle>{manualWarning ? "Backup needs attention" : "Backup ready"}</AlertTitle>
              <AlertDescription aria-live="polite">{manualMessage}</AlertDescription>
            </Alert>
          )}
          {manualDownload && (
            <div className="space-y-2">
              <Button variant="outline" asChild>
                <a href={manualDownload.url} download={manualDownload.fileName}>
                  <Download className="mr-2 h-4 w-4" />Download backup again
                </a>
              </Button>
              <p className="break-all text-xs text-muted-foreground">{manualDownload.fileName}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Automatic production backup</CardTitle>
          <CardDescription>
            Render backup attempts and the newest archive in Google Drive are tracked separately; Drive may also receive backups from GitHub Actions.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {productionStatus?.available ? (
            <>
              <p>
                Configuration: <strong>{productionStatus.configured ? "ready" : "missing or incomplete"}</strong>
              </p>
              <p>
                Last successful Render backup: <strong>{productionStatus.lastSuccessDate ?? "none recorded"}</strong>
              </p>
              {productionStatus.lastAttemptAt && (
                <p className="text-muted-foreground">
                  Last Render attempt: {new Date(productionStatus.lastAttemptAt).toLocaleString()}
                </p>
              )}
              <p>
                Latest file in Google Drive:{" "}
                <strong>
                  {productionStatus.latestDriveBackup?.available
                    ? productionStatus.latestDriveBackup.file
                      ? `${productionStatus.latestDriveBackup.file.fileName} · ${new Date(productionStatus.latestDriveBackup.file.createdAt).toLocaleString()}`
                      : "No backup file found"
                    : "Status unavailable"}
                </strong>
                {productionStatus.latestDriveBackup?.file && (
                  <span className="text-muted-foreground"> ({productionStatus.latestDriveBackup.file.source})</span>
                )}
              </p>
              {productionStatus.lastError && (
                <p className="text-destructive">The latest attempt failed. Check the production service logs.</p>
              )}
            </>
          ) : (
            <p className="text-muted-foreground">
              {productionStatus?.reason ?? "Live production status is unavailable from this workspace."}
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}