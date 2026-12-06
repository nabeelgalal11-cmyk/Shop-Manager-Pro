import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListDeclinedWorkRecommendationsQueryKey,
  useCarryForwardDeclinedWork,
  useGetEmployees,
  useListDeclinedWorkRecommendations,
  useUpdateDeclinedWorkRecommendation,
  type DeclinedWorkItem,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Loader2, History, RotateCcw, Car, UserRound, ArrowRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { DeclinedWorkHistoryPanel } from "@/components/declined-work-history";

const STATUSES = [
  ["open", "Open"],
  ["deferred", "Deferred"],
  ["completed_elsewhere", "Completed elsewhere"],
  ["superseded", "Superseded"],
  ["closed", "Closed"],
  ["carried_forward", "Carried forward"],
] as const;
const money = (value: string | number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value));
const localDateTime = (value?: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 16);
};

export default function DeclinedWork() {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const isManager = user?.roles?.some(role => role === "manager" || role === "admin") ?? false;
  const { data: employeeData } = useGetEmployees({ active: true }, { query: { enabled: isManager } });
  const employees = Array.isArray(employeeData) ? employeeData : [];
  const search = new URLSearchParams(window.location.search);
  const [customerId, setCustomerId] = useState(search.get("customerId") || "");
  const [vehicleId, setVehicleId] = useState(search.get("vehicleId") || "");
  const [targetRepairOrderId, setTargetRepairOrderId] = useState(search.get("targetRepairOrderId") || "");
  const [status, setStatus] = useState("active");
  const [priorityDraft, setPriorityDraft] = useState<Record<number, string>>({});
  const [statusDraft, setStatusDraft] = useState<Record<number, string>>({});
  const [followupDraft, setFollowupDraft] = useState<Record<number, string>>({});
  const [noteDraft, setNoteDraft] = useState<Record<number, string>>({});
  const [assigneeDraft, setAssigneeDraft] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<number[]>([]);
  const [quantityDraft, setQuantityDraft] = useState<Record<number, string>>({});
  const [priceDraft, setPriceDraft] = useState<Record<number, string>>({});
  const [taxIncludedDraft, setTaxIncludedDraft] = useState<Record<number, boolean>>({});
  const [showHistory, setShowHistory] = useState<number | null>(null);

  const params = useMemo(() => ({
    customerId: customerId ? Number(customerId) : undefined,
    vehicleId: vehicleId ? Number(vehicleId) : undefined,
    status: status as any,
    limit: 100,
  }), [customerId, vehicleId, status]);
  const { data, isLoading, error } = useListDeclinedWorkRecommendations(params);
  const update = useUpdateDeclinedWorkRecommendation();
  const carry = useCarryForwardDeclinedWork();
  const rows = data?.data ?? [];
  const chosenRows = rows.filter(row => selected.includes(row.id));
  const vehicleForCarry = chosenRows[0];
  const canCarry = !!targetRepairOrderId && chosenRows.length > 0 &&
    chosenRows.every(row => row.vehicleId === vehicleForCarry?.vehicleId && ["open", "deferred"].includes(row.status));

  async function saveRecommendation(row: DeclinedWorkItem) {
    const nextStatus = statusDraft[row.id] ?? row.status;
    const note = noteDraft[row.id] ?? row.resolutionNote ?? "";
    try {
      await update.mutateAsync({
        id: row.id,
        data: {
          status: nextStatus as any,
          priority: (priorityDraft[row.id] ?? row.priority) as any,
          assignedToId: assigneeDraft[row.id] === undefined ? undefined :
            assigneeDraft[row.id] === "unassigned" ? null : Number(assigneeDraft[row.id]),
          nextFollowUpAt: followupDraft[row.id] ? new Date(followupDraft[row.id]).toISOString() : row.nextFollowUpAt,
          resolutionNote: ["completed_elsewhere", "superseded", "closed"].includes(nextStatus) ? note : null,
        },
      });
      await client.invalidateQueries({ queryKey: getListDeclinedWorkRecommendationsQueryKey(params) });
      toast({ title: "Follow-up updated" });
    } catch (err: any) {
      toast({ title: "Could not update follow-up", description: err?.message || "Try again.", variant: "destructive" });
    }
  }

  async function assignToMe(row: DeclinedWorkItem) {
    if (!user) return;
    try {
      await update.mutateAsync({ id: row.id, data: { assignedToId: user.id } });
      await client.invalidateQueries({ queryKey: getListDeclinedWorkRecommendationsQueryKey(params) });
      toast({ title: "Assigned to you" });
    } catch (err: any) {
      toast({ title: "Could not assign follow-up", description: err?.message || "Try again.", variant: "destructive" });
    }
  }

  async function createCarryForward() {
    const targetId = Number(targetRepairOrderId);
    if (!Number.isSafeInteger(targetId) || targetId < 1 || !canCarry) {
      toast({ title: "Choose recommendations for one vehicle and an open repair order.", variant: "destructive" });
      return;
    }
    try {
      const result = await carry.mutateAsync({
        data: {
          targetRepairOrderId: targetId,
          recommendationIds: chosenRows.map(row => row.id),
          items: chosenRows.map(row => ({
            recommendationId: row.id,
            quantity: Number(quantityDraft[row.id] ?? row.originalQuantity),
            unitPrice: Number(priceDraft[row.id] ?? row.originalUnitPrice),
            priceIncludesTax: taxIncludedDraft[row.id] ?? row.priceIncludesTaxSnapshot,
          })),
        },
      });
      await client.invalidateQueries({ queryKey: getListDeclinedWorkRecommendationsQueryKey(params) });
      toast({ title: "New estimate draft created", description: "Review the repriced items before sending." });
      navigate(`/estimates/${result.revision.id}`);
    } catch (err: any) {
      toast({ title: "Could not create draft", description: err?.message || "Check the repair order and selected items.", variant: "destructive" });
    }
  }

  function createReturnVisit(row: DeclinedWorkItem) {
    navigate(`/repair-orders/new?customerId=${row.customerId}&vehicleId=${row.vehicleId}`);
  }

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate("/repair-orders")} aria-label="Back to repair orders"><ArrowLeft className="h-5 w-5" /></Button>
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-bold">Declined work follow-up</h1>
          <p className="text-sm text-muted-foreground">Track customer decisions and bring selected work into a new, repriced estimate.</p>
        </div>
      </div>
      <Card>
        <CardContent className="pt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1"><Label htmlFor="dw-customer">Customer ID</Label><Input id="dw-customer" inputMode="numeric" value={customerId} onChange={e => setCustomerId(e.target.value)} placeholder="All customers" /></div>
          <div className="space-y-1"><Label htmlFor="dw-vehicle">Vehicle ID</Label><Input id="dw-vehicle" inputMode="numeric" value={vehicleId} onChange={e => setVehicleId(e.target.value)} placeholder="All vehicles" /></div>
          <div className="space-y-1"><Label>Status</Label><Select value={status} onValueChange={setStatus}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">Open and deferred</SelectItem>{STATUSES.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1"><Label htmlFor="dw-target">Return-visit repair order ID</Label><Input id="dw-target" inputMode="numeric" value={targetRepairOrderId} onChange={e => setTargetRepairOrderId(e.target.value)} placeholder="Open repair order" /></div>
        </CardContent>
      </Card>
      {chosenRows.length > 0 && (
        <Card className="border-primary/30">
          <CardContent className="pt-5 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1">
              <p className="font-semibold">{chosenRows.length} recommendation{chosenRows.length === 1 ? "" : "s"} selected</p>
              <p className="text-sm text-muted-foreground">Use an open repair order for the same vehicle. Update quantities and current unit prices below.</p>
            </div>
            <Button onClick={createCarryForward} disabled={!canCarry || carry.isPending}>
              {carry.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-2" />}
              Create repriced estimate draft
            </Button>
          </CardContent>
        </Card>
      )}
      {isLoading ? <div className="text-sm text-muted-foreground p-8 text-center">Loading recommendations…</div>
        : error ? <Card><CardContent className="py-10 text-center text-destructive">Could not load recommendations. Refresh and try again.</CardContent></Card>
        : rows.length === 0 ? <Card><CardContent className="py-10 text-center"><p className="font-medium">No declined work found</p><p className="text-sm text-muted-foreground mt-1">Declined estimate lines are saved here automatically for advisor follow-up.</p></CardContent></Card>
        : <div className="space-y-3">{rows.map(row => {
          const active = row.status === "open" || row.status === "deferred";
          const editStatus = statusDraft[row.id] ?? row.status;
          return (
            <Card key={row.id}>
              <CardContent className="p-4 md:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-start gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    {active && <input type="checkbox" aria-label={`Select ${row.description}`} className="mt-1 h-4 w-4 accent-primary"
                      checked={selected.includes(row.id)}
                      onChange={event => setSelected(current => event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id))} />}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{row.description}</h2><Badge variant="outline" className="capitalize">{row.kind}</Badge><Badge variant={row.priority === "urgent" || row.priority === "high" ? "destructive" : "secondary"} className="capitalize">{priorityDraft[row.id] ?? row.priority}</Badge><Badge variant="outline">{STATUSES.find(([value]) => value === row.status)?.[1]}</Badge></div>
                      <p className="text-sm text-muted-foreground mt-1 flex flex-wrap gap-x-3 gap-y-1">
                        <span><UserRound className="inline h-3.5 w-3.5 mr-1" />{row.customerName}</span>
                        <span><Car className="inline h-3.5 w-3.5 mr-1" />{row.vehicleYear} {row.vehicleMake} {row.vehicleModel}</span>
                        <span>Original RO {row.sourceOrderNumber}</span>
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Declined {new Date(row.declinedAt).toLocaleDateString()}
                        {row.originalMileage != null ? ` · ${row.originalMileage.toLocaleString()} mi at visit` : ""}
                        {row.sourceCreatedAt ? ` · Estimate ${new Date(row.sourceCreatedAt).toLocaleDateString()}` : ""}
                      </p>
                      <p className="text-sm mt-2">Original quote: <strong>{money(row.originalQuotedAmount)}</strong> ({row.originalQuantity} × {money(row.originalUnitPrice)}){row.priceIncludesTaxSnapshot ? <span className="text-muted-foreground"> · part price included tax</span> : null}</p>
                      {row.assignedToId != null && <p className="text-xs text-muted-foreground mt-1">Assigned to {row.assignedToName || "staff member"}</p>}
                      {row.carriedToRevisionId && <p className="text-sm text-muted-foreground">Carried to RO #{row.carriedToRepairOrderId}, estimate revision #{row.carriedToRevisionId}</p>}
                    </div>
                  </div>
                  {active && <div className="flex gap-2 flex-wrap md:justify-end">
                    {!isManager && <Button size="sm" variant="outline" onClick={() => assignToMe(row)} disabled={update.isPending}>{row.assignedToId === user?.id ? "Assigned to you" : "Assign to me"}</Button>}
                    <Button size="sm" variant="outline" onClick={() => createReturnVisit(row)}><RotateCcw className="h-3.5 w-3.5 mr-1" />Start return visit</Button>
                  </div>}
                </div>
                {active && (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 border-t pt-4">
                    <div className="space-y-1"><Label>Priority</Label><Select value={priorityDraft[row.id] ?? row.priority} onValueChange={value => setPriorityDraft(current => ({ ...current, [row.id]: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(["low", "normal", "high", "urgent"] as const).map(value => <SelectItem key={value} value={value} className="capitalize">{value}</SelectItem>)}</SelectContent></Select></div>
                    <div className="space-y-1"><Label>Status</Label><Select value={editStatus} onValueChange={value => setStatusDraft(current => ({ ...current, [row.id]: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{STATUSES.filter(([value]) => value !== "carried_forward").map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></div>
                    <div className="space-y-1"><Label>Next follow-up</Label><Input type="datetime-local" value={followupDraft[row.id] ?? localDateTime(row.nextFollowUpAt)} onChange={e => setFollowupDraft(current => ({ ...current, [row.id]: e.target.value }))} /></div>
                    {isManager && <div className="space-y-1"><Label>Assigned staff</Label><Select value={assigneeDraft[row.id] ?? (row.assignedToId == null ? "unassigned" : String(row.assignedToId))} onValueChange={value => setAssigneeDraft(current => ({ ...current, [row.id]: value }))}><SelectTrigger><SelectValue placeholder="Choose staff" /></SelectTrigger><SelectContent><SelectItem value="unassigned">Unassigned</SelectItem>{employees.map(employee => <SelectItem key={employee.id} value={String(employee.id)}>{employee.firstName} {employee.lastName}</SelectItem>)}</SelectContent></Select></div>}
                    <div className="space-y-1 sm:col-span-2"><Label>{["completed_elsewhere", "superseded", "closed"].includes(editStatus) ? "Resolution note (required)" : "Resolution note"}</Label><Input maxLength={1000} value={noteDraft[row.id] ?? row.resolutionNote ?? ""} onChange={e => setNoteDraft(current => ({ ...current, [row.id]: e.target.value }))} placeholder="Reason or context for the next advisor" /></div>
                    <div className="sm:col-span-2 lg:col-span-5 flex justify-end"><Button size="sm" onClick={() => saveRecommendation(row)} disabled={update.isPending}>Save follow-up</Button></div>
                  </div>
                )}
                {selected.includes(row.id) && (
                  <div className="grid gap-3 sm:grid-cols-2 border-t pt-3">
                    <div className="space-y-1"><Label>Current quantity</Label><Input type="number" min="0.001" step="0.001" value={quantityDraft[row.id] ?? row.originalQuantity} onChange={e => setQuantityDraft(current => ({ ...current, [row.id]: e.target.value }))} /></div>
                    <div className="space-y-1"><Label>Current unit price</Label><Input type="number" min="0" step="0.01" value={priceDraft[row.id] ?? row.originalUnitPrice} onChange={e => setPriceDraft(current => ({ ...current, [row.id]: e.target.value }))} /></div>
                    {row.kind === "part" && <div className="sm:col-span-2 flex items-center gap-2 pt-2"><input id={`tax-included-${row.id}`} type="checkbox" checked={taxIncludedDraft[row.id] ?? row.priceIncludesTaxSnapshot} onChange={e => setTaxIncludedDraft(current => ({ ...current, [row.id]: e.target.checked }))} /><Label htmlFor={`tax-included-${row.id}`}>Current part price already includes tax</Label></div>}
                  </div>
                )}
                <div className="border-t pt-3">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setShowHistory(current => current === row.id ? null : row.id)}><History className="h-4 w-4 mr-1" />{showHistory === row.id ? "Hide history" : "Audit history"}</Button>
                  {showHistory === row.id && <DeclinedWorkHistoryPanel id={row.id} />}
                </div>
              </CardContent>
            </Card>
          );
        })}</div>}
      {chosenRows.length > 0 && !canCarry && <p className="text-xs text-muted-foreground text-right">Select recommendations for one vehicle and enter its open repair-order ID. You can start a return visit from any recommendation.</p>}
    </div>
  );
}
