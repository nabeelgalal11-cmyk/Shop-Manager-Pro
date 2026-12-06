import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useGetVehicles, getGetVehiclesQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, Plus, Trash2, Camera, Loader2, X } from "lucide-react";
import { InspectionVoiceNotes } from "@/components/inspection-voice-notes";
import type { InspectionPhotoResult } from "@workspace/api-client-react";

type Status = "pass" | "attention" | "fail" | "not_inspected";

interface InspectionItem {
  id: string;
  label: string;
  status: Status;
  note: string;
  photos: string[];
  estimatedCost?: number | null;
}

const DEFAULT_ITEMS: { label: string; status: Status }[] = [
  { label: "Brakes (front)", status: "not_inspected" },
  { label: "Brakes (rear)", status: "not_inspected" },
  { label: "Tires (tread depth)", status: "not_inspected" },
  { label: "Battery", status: "not_inspected" },
  { label: "Engine oil", status: "not_inspected" },
  { label: "Coolant", status: "not_inspected" },
  { label: "Wipers", status: "not_inspected" },
  { label: "Lights", status: "not_inspected" },
  { label: "Suspension", status: "not_inspected" },
  { label: "Belts & hoses", status: "not_inspected" },
];

const STATUS_CFG: Record<Status, { label: string; cls: string; chipCls: string }> = {
  pass:           { label: "Pass",          cls: "bg-green-600 text-white hover:bg-green-700",       chipCls: "border-green-600 text-green-700 dark:text-green-300" },
  attention:      { label: "Attention",     cls: "bg-amber-500 text-white hover:bg-amber-600",       chipCls: "border-amber-500 text-amber-700 dark:text-amber-300" },
  fail:           { label: "Fail",          cls: "bg-red-600 text-white hover:bg-red-700",           chipCls: "border-red-600 text-red-700 dark:text-red-300" },
  not_inspected:  { label: "Not inspected", cls: "bg-slate-400 text-white hover:bg-slate-500",       chipCls: "border-slate-400 text-slate-600 dark:text-slate-300" },
};

function newId() { return `it-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; }

async function uploadPhoto(file: File): Promise<string> {
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error("Choose a non-empty photo of 20 MB or smaller.");
  const form = new FormData();
  form.append("file", file);
  const r = await fetch("/api/storage/inspection-photos", {
    method: "POST",
    credentials: "include",
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || `Photo upload failed (${r.status}). Please try again.`);
  const result = data as InspectionPhotoResult;
  if (!result || !/^\/inspection-photos\/[1-9]\d*$/.test(result.objectPath)) throw new Error("The server returned an invalid photo path. Please retry.");
  return result.objectPath;
}

function ItemRow({
  item, onChange, onRemove, onUploadChange, disabled,
}: { item: InspectionItem; onChange: (update: (current: InspectionItem) => InspectionItem) => void;
  onRemove: () => void; onUploadChange: (id: string, busy: boolean) => void; disabled: boolean; }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const cfg = STATUS_CFG[item.status];

  async function handleFiles(fl: FileList | null) {
    if (!fl || fl.length === 0) return;
    setUploading(true);
    setUploadError("");
    onUploadChange(item.id, true);
    try {
      const failures: string[] = [];
      for (const f of Array.from(fl)) {
        try {
          const path = await uploadPhoto(f);
          // Functional updates preserve edits and earlier successes during a batch.
          onChange(current => ({ ...current, photos: [...current.photos, path] }));
        } catch (error) {
          failures.push(`${f.name}: ${error instanceof Error ? error.message : "Upload failed"}`);
        }
      }
      setUploadError(failures.join(" "));
    } finally {
      setUploading(false);
      onUploadChange(item.id, false);
      if (fileRef.current) fileRef.current.value = "";
      if (cameraRef.current) cameraRef.current.value = "";
    }
  }

  return (
    <fieldset disabled={disabled} className={`border rounded-md p-3 space-y-3 border-l-4 min-w-0`} style={{ borderLeftColor:
      item.status === "pass" ? "#16a34a" :
      item.status === "attention" ? "#f59e0b" :
      item.status === "fail" ? "#dc2626" : "#94a3b8" }}>
      <div className="flex items-start gap-2">
        <Input
          value={item.label}
          onChange={(e) => { const label = e.target.value; onChange(current => ({ ...current, label })); }}
          placeholder="Item (e.g. Front brake pads)"
          className="flex-1"
        />
        <Button type="button" variant="ghost" size="icon" onClick={onRemove} disabled={uploading} aria-label="Remove inspection item" className="text-destructive">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {(["pass","attention","fail","not_inspected"] as Status[]).map(s => (
          <Button
            key={s}
            type="button"
            size="sm"
            variant={item.status === s ? "default" : "outline"}
            className={item.status === s ? STATUS_CFG[s].cls : ""}
            onClick={() => onChange(current => ({ ...current, status: s }))}
          >
            {STATUS_CFG[s].label}
          </Button>
        ))}
      </div>

      <div className="space-y-2">
        <Textarea
          value={item.note}
          onChange={(e) => { const note = e.target.value; onChange(current => ({ ...current, note })); }}
          placeholder="Notes for the customer (e.g. 3mm pads remaining, recommend replacement)"
          rows={2}
          className="flex-1"
        />
        <InspectionVoiceNotes onTranscript={(text) => onChange(current => ({ ...current, note: `${current.note ? current.note + " " : ""}${text}` }))} />
      </div>

      {(item.status === "attention" || item.status === "fail") && (
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">Est. cost</Label>
          <Input
            type="number" step="0.01" inputMode="decimal"
            value={item.estimatedCost ?? ""}
            onChange={(e) => { const estimatedCost = e.target.value === "" ? null : Number(e.target.value); onChange(current => ({ ...current, estimatedCost })); }}
            className="w-32 h-8"
            placeholder="0.00"
          />
        </div>
      )}

      <div>
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <span className="text-xs font-medium text-muted-foreground">Photos ({item.photos.length})</span>
          <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={uploading}>
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Camera className="h-3.5 w-3.5 mr-1" />}
            {uploading ? "Uploading…" : "Add photo"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => cameraRef.current?.click()} disabled={uploading}>
            Take photo
          </Button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple className="hidden" aria-label={`Choose photos for ${item.label}`}
            onChange={(e) => handleFiles(e.target.files)} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" aria-label={`Take photo for ${item.label}`}
            onChange={(e) => handleFiles(e.target.files)} />
        </div>
        <p className="text-xs text-muted-foreground">JPG, PNG, WebP or GIF · up to 20 MB each. Photos are attached when you save the inspection.</p>
        {uploadError && <p className="text-sm text-destructive mt-2" role="alert">{uploadError} Successfully uploaded photos have been kept; retry only the failed photos.</p>}
        {item.photos.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {item.photos.map((p, i) => (
              <div key={p + i} className="relative h-20 w-20 rounded border overflow-hidden group">
                <img src={`/api/storage${p}`} alt={`Inspection photo ${i + 1}`} className="h-full w-full object-cover" />
                <button type="button"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => onChange(current => ({ ...current, photos: current.photos.filter((x) => x !== p) }))}
                  className="absolute top-0 right-0 bg-black/60 text-white rounded-bl px-2 py-1">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold border ${cfg.chipCls}`}>{cfg.label}</div>
    </fieldset>
  );
}

export default function InspectionsNew() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [savedId, setSavedId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingIds, setUploadingIds] = useState<Set<string>>(new Set());
  const uploadsRef = useRef(new Set<string>());
  function onUploadChange(id: string, busy: boolean) {
    if (busy) uploadsRef.current.add(id); else uploadsRef.current.delete(id);
    setUploadingIds(new Set(uploadsRef.current));
  }

  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const editId = params.get("edit") ? Number(params.get("edit")) : null;

  const { data: vehicles } = useGetVehicles({ limit: 200 }, { query: { queryKey: getGetVehiclesQueryKey({ limit: 200 }) } });

  const [vehicleId, setVehicleId] = useState<number | "">("");
  const [type, setType] = useState("Multi-Point Inspection");
  const [overallCondition, setOverallCondition] = useState("good");
  const [mileage, setMileage] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<InspectionItem[]>(
    DEFAULT_ITEMS.map((d) => ({ id: newId(), label: d.label, status: d.status, note: "", photos: [] }))
  );

  // Load existing inspection on edit
  useEffect(() => {
    if (!editId) return;
    fetch(`/api/inspections/${editId}`, { credentials: "include" }).then(r => r.json()).then((d) => {
      setSavedId(d.id);
      setVehicleId(d.vehicleId);
      setType(d.type || "Multi-Point Inspection");
      setOverallCondition(d.overallCondition || "good");
      setMileage(d.mileage ? String(d.mileage) : "");
      setNotes(d.notes || "");
      const arr: any[] = Array.isArray(d.items) ? d.items : [];
      if (arr.length) {
        setItems(arr.map((it: any, idx: number): InspectionItem => ({
          id: it.id || `it-${idx}`,
          label: it.label || "",
          status: ((): Status => {
            const s = it.status;
            if (s === "pass" || s === "attention" || s === "fail" || s === "not_inspected") return s;
            if (s === "ok") return "pass";
            if (s === "needs_attention") return "attention";
            if (s === "urgent") return "fail";
            return "not_inspected";
          })(),
          note: it.note || it.notes || "",
          photos: Array.isArray(it.photos) ? it.photos : [],
          estimatedCost: it.estimatedCost ?? null,
        })));
      }
    }).catch(() => {});
  }, [editId]);

  async function save() {
    if (uploadsRef.current.size || saving) return;
    if (!vehicleId) {
      toast({ title: "Select a vehicle", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const body = {
        vehicleId: Number(vehicleId),
        type,
        overallCondition,
        mileage: mileage ? Number(mileage) : null,
        notes,
        items,
      };
      const url = savedId ? `/api/inspections/${savedId}` : "/api/inspections";
      const method = savedId ? "PUT" : "POST";
      const r = await fetch(url, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json();
      setSavedId(data.id);
      toast({ title: savedId ? "Inspection updated" : "Inspection saved" });
    } catch (err: any) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="p-4 md:p-8 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => setLocation("/inspections")}><ArrowLeft className="h-5 w-5" /></Button>
        <h1 className="text-2xl md:text-3xl font-bold">{editId ? "Edit Inspection" : "New Inspection"}</h1>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Vehicle & overview</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label>Vehicle</Label>
            <Select value={vehicleId ? String(vehicleId) : undefined} onValueChange={(v) => setVehicleId(Number(v))}>
              <SelectTrigger><SelectValue placeholder="Select a vehicle" /></SelectTrigger>
              <SelectContent>
                {vehicles?.data?.map((v: any) => (
                  <SelectItem key={v.id} value={String(v.id)}>
                    {v.year} {v.make} {v.model}{v.licensePlate ? ` · ${v.licensePlate}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Inspection Type</Label>
            <Input value={type} onChange={(e) => setType(e.target.value)} />
          </div>
          <div>
            <Label>Overall Condition</Label>
            <Select value={overallCondition} onValueChange={setOverallCondition}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="good">Good</SelectItem>
                <SelectItem value="fair">Fair</SelectItem>
                <SelectItem value="poor">Poor</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Mileage</Label>
            <Input type="number" inputMode="numeric" value={mileage} onChange={(e) => setMileage(e.target.value)} />
          </div>
          <div className="md:col-span-2">
            <Label>Notes (internal)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Inspection items</CardTitle>
          <Button type="button" size="sm" variant="outline"
            onClick={() => setItems([...items, { id: newId(), label: "", status: "not_inspected", note: "", photos: [] }])}>
            <Plus className="h-4 w-4 mr-1" /> Add item
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {items.map((it) => (
            <ItemRow
              key={it.id}
              item={it}
              disabled={saving}
              onUploadChange={onUploadChange}
              onChange={(update) => setItems(current => current.map(x => x.id === it.id ? update(x) : x))}
              onRemove={() => setItems(current => current.filter(x => x.id !== it.id))}
            />
          ))}
        </CardContent>
      </Card>

      <div className="sticky bottom-0 bg-background/95 backdrop-blur py-3 border-t flex items-center justify-end gap-2 -mx-4 px-4 md:mx-0 md:px-0 md:border-0 md:static md:bg-transparent">
        {savedId && (
          <Button type="button" variant="outline" disabled={uploadingIds.size > 0 || saving} onClick={() => setLocation(`/inspections/${savedId}`)}>
            View detail
          </Button>
        )}
        {uploadingIds.size > 0 && <span className="text-xs text-muted-foreground" role="status">Wait for photo uploads before saving.</span>}
        <Button type="button" onClick={save} disabled={saving || uploadingIds.size > 0}>
          {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
          {savedId ? "Update" : "Save inspection"}
        </Button>
      </div>
    </div>
  );
}
