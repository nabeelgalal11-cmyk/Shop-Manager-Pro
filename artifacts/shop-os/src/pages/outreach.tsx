import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListOutreachCampaigns, getListOutreachCampaignsQueryKey,
  useGetOutreachWorkerStatus, getGetOutreachWorkerStatusQueryKey,
  useCreateOutreachCampaign, useGetOutreachCampaign, getGetOutreachCampaignQueryKey,
  useUpdateOutreachCampaign, usePreviewOutreachCampaign, useApproveOutreachCampaign,
  useListOutreachDeliveries, getListOutreachDeliveriesQueryKey,
  type OutreachCampaign, type OutreachCampaignInput, type OutreachCampaignUpdate,
  type OutreachDelivery,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { Activity, ArrowRight, BellRing, CalendarClock, Check, ChevronRight, Mail, MessageSquareText, Pause, Play, Plus, RefreshCw, ShieldCheck, Users, X } from "lucide-react";

const blankCampaign: OutreachCampaignInput = {
  name: "",
  triggerType: "service_due",
  channel: "sms",
  offsetMinutes: 0,
  timeZone: "",
  sendWindowStart: "09:00",
  sendWindowEnd: "17:00",
  subject: "",
  body: "",
};

const triggerLabels: Record<string, string> = {
  service_due: "Service due",
  appointment: "Appointment",
  declined_work: "Declined work",
};

const formatDate = (value?: string | null, timeZone?: string) => value
  ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) }).format(new Date(value))
  : "—";

function statusTone(status: string) {
  if (status === "active" || status === "delivered" || status === "response") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (status === "paused" || status === "scheduled" || status === "sent") return "border-amber-200 bg-amber-50 text-amber-800";
  if (status === "failed" || status === "cancelled") return "border-rose-200 bg-rose-50 text-rose-800";
  if (status === "suppressed") return "border-slate-200 bg-slate-100 text-slate-700";
  return "border-border bg-muted text-muted-foreground";
}

function DeliveryState({ delivery }: { delivery: OutreachDelivery }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="outline" className={`capitalize ${statusTone(delivery.status)}`} data-testid={`status-delivery-${delivery.id}`}>
        {delivery.status}
      </Badge>
      <span className="text-xs text-muted-foreground">{delivery.attributionStatus === "response" ? `Response · ${formatDate(delivery.responseAt)}` : "Attribution unknown"}</span>
    </div>
  );
}

export default function Outreach() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const campaignsQuery = useListOutreachCampaigns({ query: { queryKey: getListOutreachCampaignsQueryKey() } });
  const workerQuery = useGetOutreachWorkerStatus({ query: { queryKey: getGetOutreachWorkerStatusQueryKey() } });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<OutreachCampaignInput>(blankCampaign);
  const [previewOpen, setPreviewOpen] = useState(false);
  const campaigns = campaignsQuery.data ?? [];
  const selected = campaigns.find(c => c.id === selectedId) ?? null;
  const detailQuery = useGetOutreachCampaign(selectedId ?? 0, {
    query: { enabled: !!selectedId, queryKey: getGetOutreachCampaignQueryKey(selectedId ?? 0) },
  });
  const campaign = detailQuery.data ?? selected;
  const deliveriesQuery = useListOutreachDeliveries(selectedId ?? 0, {
    query: { enabled: !!selectedId, queryKey: getListOutreachDeliveriesQueryKey(selectedId ?? 0) },
  });
  const createCampaign = useCreateOutreachCampaign();
  const updateCampaign = useUpdateOutreachCampaign();
  const previewCampaign = usePreviewOutreachCampaign();
  const approveCampaign = useApproveOutreachCampaign();
  const preview = previewCampaign.data;
  const deliveryList = deliveriesQuery.data;
  const deliveries = Array.isArray(deliveryList) ? deliveryList : (deliveryList as any)?.data ?? [];

  const summary = useMemo(() => ({
    active: campaigns.filter(c => c.status === "active").length,
    drafts: campaigns.filter(c => c.status === "draft").length,
    paused: campaigns.filter(c => c.status === "paused").length,
  }), [campaigns]);

  const refreshCampaigns = () => {
    queryClient.invalidateQueries({ queryKey: getListOutreachCampaignsQueryKey() });
    if (selectedId) {
      queryClient.invalidateQueries({ queryKey: getGetOutreachCampaignQueryKey(selectedId) });
      queryClient.invalidateQueries({ queryKey: getListOutreachDeliveriesQueryKey(selectedId) });
    }
  };

  const openCreate = () => {
    setEditingId(null);
    setForm({ ...blankCampaign });
    setFormOpen(true);
  };

  const create = () => {
    if (!form.name.trim() || !form.body.trim()) {
      toast({ title: "Add a campaign name and message", variant: "destructive" });
      return;
    }
    if (editingId !== null) {
      updateCampaign.mutate({
        id: editingId,
        data: {
          ...form,
          name: form.name.trim(),
          body: form.body.trim(),
          subject: form.channel === "email" ? form.subject || null : null,
        } as OutreachCampaignUpdate,
      }, {
        onSuccess: () => {
          refreshCampaigns();
          setFormOpen(false);
          toast({ title: "Draft updated" });
        },
        onError: () => toast({ title: "Could not update draft", description: "Check the fields and try again.", variant: "destructive" }),
      });
      return;
    }
    createCampaign.mutate({ data: { ...form, name: form.name.trim(), body: form.body.trim(), subject: form.channel === "email" ? form.subject || null : null } }, {
      onSuccess: (created) => {
        refreshCampaigns();
        setFormOpen(false);
        setSelectedId(created.id);
        toast({ title: "Draft created", description: "Preview the audience before you approve it." });
      },
      onError: () => toast({ title: "Could not create campaign", description: "Check the fields and try again.", variant: "destructive" }),
    });
  };

  const openEdit = (item: OutreachCampaign) => {
    setEditingId(item.id);
    setForm({
      name: item.name,
      triggerType: item.triggerType,
      channel: item.channel,
      offsetMinutes: item.offsetMinutes,
      timeZone: item.timeZone,
      sendWindowStart: item.sendWindowStart,
      sendWindowEnd: item.sendWindowEnd,
      subject: item.subject ?? "",
      body: item.body,
    });
    setFormOpen(true);
  };

  const changeStatus = (nextStatus: "paused" | "active" | "cancelled") => {
    if (!campaign) return;
    updateCampaign.mutate({ id: campaign.id, data: { status: nextStatus } as OutreachCampaignUpdate }, {
      onSuccess: () => {
        refreshCampaigns();
        toast({ title: nextStatus === "active" ? "Campaign resumed" : nextStatus === "paused" ? "Campaign paused" : "Campaign cancelled" });
      },
      onError: () => toast({ title: "Status was not updated", variant: "destructive" }),
    });
  };

  const runPreview = () => {
    if (!campaign) return;
    previewCampaign.mutate({ id: campaign.id }, {
      onSuccess: () => setPreviewOpen(true),
      onError: () => toast({ title: "Audience preview failed", description: "The campaign has not been approved.", variant: "destructive" }),
    });
  };

  const approve = () => {
    if (!campaign || !preview) return;
    approveCampaign.mutate({ id: campaign.id }, {
      onSuccess: () => {
        refreshCampaigns();
        setPreviewOpen(false);
        toast({ title: "Campaign approved", description: "ShopOS will process eligible outreach in the configured window." });
      },
      onError: () => toast({ title: "Approval failed", variant: "destructive" }),
    });
  };

  const pageError = campaignsQuery.isError;

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 p-4 sm:p-6 lg:p-8" data-testid="page-outreach">
      <div className="flex flex-col justify-between gap-5 border-b border-border/80 pb-6 md:flex-row md:items-end">
        <div>
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">
            <span className="h-px w-7 bg-primary" /> Customer communication
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">Outreach</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Build deliberate follow-ups, review who qualifies, and keep every outcome visible.</p>
        </div>
        <Button onClick={openCreate} className="h-11 self-start gap-2 px-4 md:self-auto" data-testid="button-create-campaign">
          <Plus className="h-4 w-4" /> New campaign
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
          <div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Active journeys</span><Activity className="h-4 w-4 text-emerald-700" /></div>
          <div className="mt-2 font-mono text-2xl font-semibold" data-testid="text-active-campaign-count">{campaignsQuery.isLoading ? "—" : summary.active}</div>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
          <div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Awaiting review</span><ShieldCheck className="h-4 w-4 text-amber-700" /></div>
          <div className="mt-2 font-mono text-2xl font-semibold">{campaignsQuery.isLoading ? "—" : summary.drafts}</div>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
          <div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Paused</span><Pause className="h-4 w-4 text-muted-foreground" /></div>
          <div className="mt-2 font-mono text-2xl font-semibold">{campaignsQuery.isLoading ? "—" : summary.paused}</div>
        </div>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(380px,0.82fr)]">
        <Card className="overflow-hidden border-border shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between border-b bg-muted/25 px-5 py-4">
            <div><CardTitle className="text-base">Campaigns</CardTitle><p className="mt-1 text-xs text-muted-foreground">Select a journey to review its settings and history.</p></div>
            <span className="font-mono text-xs text-muted-foreground">{campaigns.length.toString().padStart(2, "0")} total</span>
          </CardHeader>
          <CardContent className="p-0">
            {campaignsQuery.isLoading ? (
              <div className="space-y-3 p-5" aria-label="Loading campaigns">{[0, 1, 2].map(n => <Skeleton key={n} className="h-[76px] w-full rounded-lg" />)}</div>
            ) : pageError ? (
              <div className="m-5 rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900">
                <p className="font-semibold">Campaigns could not load</p><p className="mt-1 text-rose-800/80">Your workspace is unchanged. Try the list again.</p>
                <Button variant="outline" size="sm" className="mt-3 border-rose-300 bg-white" onClick={() => campaignsQuery.refetch()}><RefreshCw className="mr-2 h-3.5 w-3.5" />Retry</Button>
              </div>
            ) : campaigns.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary"><BellRing className="h-5 w-5" /></div>
                <h3 className="mt-4 font-semibold">No outreach journeys yet</h3><p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">Start with one useful follow-up. Every new campaign begins as a draft for staff review.</p>
                <Button className="mt-5" onClick={openCreate}><Plus className="mr-2 h-4 w-4" />Build first campaign</Button>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {campaigns.map((item) => (
                  <button key={item.id} type="button" onClick={() => { setSelectedId(item.id); setPreviewOpen(false); }} className={`group flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-muted/35 ${selectedId === item.id ? "bg-primary/[0.045] shadow-[inset_3px_0_0_hsl(var(--primary))]" : ""}`} data-testid={`button-select-campaign-${item.id}`}>
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${item.channel === "sms" ? "bg-emerald-50 text-emerald-800" : "bg-sky-50 text-sky-800"}`}>{item.channel === "sms" ? <MessageSquareText className="h-4 w-4" /> : <Mail className="h-4 w-4" />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2"><span className="truncate font-semibold">{item.name}</span><Badge variant="outline" className={`text-[10px] capitalize ${statusTone(item.status)}`}>{item.status}</Badge></span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"><span>{triggerLabels[item.triggerType]}</span><span aria-hidden="true">·</span><span className="uppercase">{item.channel}</span><span aria-hidden="true">·</span><span>{item.sendWindowStart}–{item.sendWindowEnd}</span></span>
                    </span>
                    <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 ${selectedId === item.id ? "text-primary" : ""}`} />
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-5">
          {campaign ? (
            <>
              <Card className="overflow-hidden border-border shadow-sm">
                <div className="h-1 bg-primary" />
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground"><span className="font-mono">Journey {String(campaign.id).padStart(3, "0")}</span><span>·</span><span>{campaign.channel}</span></div><CardTitle className="mt-2 text-xl">{campaign.name}</CardTitle></div>
                    <Badge variant="outline" className={`capitalize ${statusTone(campaign.status)}`}>{campaign.status}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {detailQuery.isLoading ? <Skeleton className="h-20 w-full" /> : detailQuery.isError ? <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">Campaign detail could not load. <button className="ml-1 underline" onClick={() => detailQuery.refetch()}>Retry</button></div> : null}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg bg-muted/45 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Trigger</p><p className="mt-1 text-sm font-semibold">{triggerLabels[campaign.triggerType]}</p></div>
                    <div className="rounded-lg bg-muted/45 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Send window</p><p className="mt-1 font-mono text-sm font-semibold">{campaign.sendWindowStart} – {campaign.sendWindowEnd}</p></div>
                    <div className="rounded-lg bg-muted/45 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Timing offset</p><p className="mt-1 text-sm font-semibold">{campaign.offsetMinutes === 0 ? "At trigger" : `${Math.abs(campaign.offsetMinutes)} min ${campaign.offsetMinutes > 0 ? "after" : "before"}`}</p></div>
                    <div className="rounded-lg bg-muted/45 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Time zone</p><p className="mt-1 truncate font-mono text-xs font-semibold">{campaign.timeZone}</p></div>
                  </div>
                  {campaign.subject && <div className="text-sm"><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Subject</span><p className="mt-1 font-medium">{campaign.subject}</p></div>}
                  <div className="rounded-lg border border-border bg-[#fbfaf7] p-4"><p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Message content</p><p className="whitespace-pre-wrap text-sm leading-relaxed">{campaign.body}</p></div>
                  <div className="flex flex-wrap gap-2 border-t pt-4">
                    {campaign.status === "draft" && <Button variant="outline" onClick={() => openEdit(campaign)} data-testid="button-edit-draft">Edit draft</Button>}
                    {campaign.status === "draft" && <Button onClick={runPreview} disabled={previewCampaign.isPending} className="gap-2" data-testid="button-preview-audience"><Users className="h-4 w-4" />{previewCampaign.isPending ? "Building preview…" : "Preview audience"}</Button>}
                    {campaign.status === "active" && <Button variant="outline" onClick={() => changeStatus("paused")} disabled={updateCampaign.isPending} data-testid="button-pause-campaign"><Pause className="mr-2 h-4 w-4" />Pause</Button>}
                    {campaign.status === "paused" && <Button onClick={() => changeStatus("active")} disabled={updateCampaign.isPending} data-testid="button-resume-campaign"><Play className="mr-2 h-4 w-4" />Resume</Button>}
                    {campaign.status !== "cancelled" && campaign.status !== "active" && <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => changeStatus("cancelled")} disabled={updateCampaign.isPending} data-testid="button-cancel-campaign"><X className="mr-2 h-4 w-4" />Cancel</Button>}
                    {campaign.status === "active" && <span className="inline-flex items-center gap-2 rounded-md bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"><Check className="h-3.5 w-3.5" />Approved {formatDate(campaign.approvedAt)}</span>}
                    {campaign.status === "draft" && <p className="basis-full text-xs text-muted-foreground">Drafts never send. Preview and staff approval are separate steps.</p>}
                  </div>
                </CardContent>
              </Card>

              <Card className="border-border shadow-sm">
                <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b px-5 py-4">
                  <div><CardTitle className="text-base">Recent outcomes</CardTitle><p className="mt-1 text-xs text-muted-foreground">Delivery state and response attribution are tracked separately.</p></div>
                  <span className="rounded-full bg-muted px-2 py-1 font-mono text-xs">{deliveries.length}</span>
                </CardHeader>
                <CardContent className="p-0">
                  {deliveriesQuery.isLoading ? <div className="space-y-3 p-4">{[0, 1].map(i => <Skeleton key={i} className="h-12 w-full" />)}</div>
                    : deliveriesQuery.isError ? <div className="p-5 text-sm text-rose-800">Could not load delivery outcomes. <button className="underline" onClick={() => deliveriesQuery.refetch()}>Retry</button></div>
                    : deliveries.length ? <div className="divide-y">{deliveries.slice(0, 8).map((delivery: OutreachDelivery) => <div key={delivery.id} className="flex items-center justify-between gap-3 px-5 py-3" data-testid={`row-outreach-delivery-${delivery.id}`}><div className="min-w-0"><p className="truncate text-sm font-medium">{delivery.customerName}</p><p className="mt-0.5 text-xs text-muted-foreground">{formatDate(delivery.scheduledAt)}{delivery.failureReason ? ` · ${delivery.failureReason}` : delivery.suppressionReason ? ` · ${delivery.suppressionReason}` : ""}</p></div><DeliveryState delivery={delivery} /></div>)}</div>
                    : <div className="px-5 py-8 text-center"><CalendarClock className="mx-auto h-5 w-5 text-muted-foreground" /><p className="mt-2 text-sm font-medium">No delivery history yet</p><p className="mt-1 text-xs text-muted-foreground">Scheduled and completed outcomes will appear here.</p></div>}
                </CardContent>
              </Card>
            </>
          ) : (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><ArrowRight className="h-5 w-5" /></div>
              <p className="mt-4 font-semibold">Choose a campaign</p><p className="mt-1 max-w-xs text-sm text-muted-foreground">Its schedule, approval state, and recent customer outcomes will show here.</p>
            </div>
          )}
          <div className="flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
            <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${workerQuery.data?.configured ? "bg-emerald-500" : workerQuery.isLoading ? "bg-amber-400" : "bg-slate-400"}`} />
            <div className="flex-1"><p className="font-semibold text-foreground">Outreach worker {workerQuery.isLoading ? "checking" : workerQuery.isError ? "status unavailable" : workerQuery.data?.configured ? "configured" : "not configured"}</p>
              {workerQuery.data && <p className="mt-1">Last cycle {formatDate(workerQuery.data.lastCompletedAt)}{workerQuery.data.lastStartedAt ? ` · started ${formatDate(workerQuery.data.lastStartedAt)}` : ""}</p>}
              {workerQuery.isError && <button className="mt-1 underline" onClick={() => workerQuery.refetch()}>Retry status check</button>}
            </div>
          </div>
        </div>
      </div>

      {formOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-3 backdrop-blur-[2px]" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setFormOpen(false); }}>
        <div role="dialog" aria-modal="true" aria-labelledby="new-campaign-title" className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-card shadow-2xl">
          <div className="flex items-start justify-between border-b px-6 py-5"><div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-primary">{editingId ? "Draft changes" : "New journey · Draft"}</p><h2 id="new-campaign-title" className="mt-1 text-xl font-bold">{editingId ? "Edit campaign" : "Campaign setup"}</h2><p className="mt-1 text-sm text-muted-foreground">Nothing sends until staff previews and approves.</p></div><button aria-label="Close" onClick={() => setFormOpen(false)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" data-testid="button-close-campaign-form"><X className="h-4 w-4" /></button></div>
          <div className="grid gap-4 p-6 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="campaign-name">Campaign name</Label><Input id="campaign-name" data-testid="input-campaign-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Spring inspection follow-up" maxLength={120} /></div>
            <div className="space-y-1.5"><Label htmlFor="campaign-trigger">Trigger</Label><select id="campaign-trigger" data-testid="select-campaign-trigger" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={form.triggerType} onChange={e => setForm(f => ({ ...f, triggerType: e.target.value as OutreachCampaignInput["triggerType"] }))}><option value="service_due">Service due</option><option value="appointment">Appointment</option><option value="declined_work">Declined work</option></select></div>
            <div className="space-y-1.5"><Label htmlFor="campaign-channel">Channel</Label><select id="campaign-channel" data-testid="select-campaign-channel" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={form.channel} onChange={e => setForm(f => ({ ...f, channel: e.target.value as OutreachCampaignInput["channel"] }))}><option value="sms">Text message</option><option value="email">Email</option></select></div>
            <div className="space-y-1.5"><Label htmlFor="campaign-offset">Offset from trigger (minutes)</Label><Input id="campaign-offset" type="number" min={-43200} max={43200} step={1} data-testid="input-campaign-offset" value={form.offsetMinutes} onChange={e => setForm(f => ({ ...f, offsetMinutes: Number(e.target.value) }))} /><p className="text-[11px] text-muted-foreground">Use a negative number to send before the due event.</p></div>
            <div className="space-y-1.5"><Label htmlFor="campaign-timezone">Campaign time zone</Label><Input id="campaign-timezone" data-testid="input-campaign-timezone" value={form.timeZone} onChange={e => setForm(f => ({ ...f, timeZone: e.target.value }))} placeholder="Example: America/New_York" maxLength={100} /><p className="text-[11px] text-muted-foreground">Required fallback. A customer's saved time zone takes priority.</p></div>
            <div className="space-y-1.5"><Label htmlFor="window-start">Window opens</Label><Input id="window-start" type="time" data-testid="input-window-start" value={form.sendWindowStart} onChange={e => setForm(f => ({ ...f, sendWindowStart: e.target.value }))} /></div>
            <div className="space-y-1.5"><Label htmlFor="window-end">Window closes</Label><Input id="window-end" type="time" data-testid="input-window-end" value={form.sendWindowEnd} onChange={e => setForm(f => ({ ...f, sendWindowEnd: e.target.value }))} /></div>
            {form.channel === "email" && <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="campaign-subject">Email subject</Label><Input id="campaign-subject" data-testid="input-campaign-subject" value={form.subject ?? ""} onChange={e => setForm(f => ({ ...f, subject: e.target.value }))} maxLength={200} /></div>}
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="campaign-body">Message</Label><Textarea id="campaign-body" data-testid="input-campaign-body" rows={5} value={form.body} onChange={e => setForm(f => ({ ...f, body: e.target.value }))} maxLength={4000} placeholder="Write a short, specific note for the customer." /><p className="text-right text-[11px] text-muted-foreground">{form.body.length}/4000</p><p className="text-[11px] leading-relaxed text-muted-foreground">Variables: {"{{customerName}}"}, {"{{vehicleInfo}}"}, {"{{serviceType}}"}, {"{{dueDate}}"}, {"{{dueMileage}}"}, {"{{appointmentDateTime}}"}, {"{{description}}"}, {"{{followUpDate}}"}, {"{{shopName}}"}. Missing values are left blank. Mileage uses only a saved reminder value.</p></div>
          </div>
          <div className="flex justify-end gap-2 border-t bg-muted/20 px-6 py-4"><Button variant="outline" onClick={() => setFormOpen(false)}>Keep working later</Button><Button onClick={create} disabled={createCampaign.isPending || updateCampaign.isPending} data-testid="button-save-campaign">{createCampaign.isPending || updateCampaign.isPending ? "Saving draft…" : editingId ? "Save changes" : "Save draft"}</Button></div>
        </div>
      </div>}

      {previewOpen && preview && campaign && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-[2px]">
        <div role="dialog" aria-modal="true" aria-labelledby="preview-title" className="max-h-[92dvh] w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-card shadow-2xl">
          <div className="border-b px-6 py-5"><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-primary">Staff review · {campaign.name}</p><h2 id="preview-title" className="mt-1 text-xl font-bold">Audience preview</h2><p className="mt-1 text-sm text-muted-foreground">Review eligibility and sample content before the separate approval step.</p></div>
          <div className="grid gap-3 p-6 sm:grid-cols-3">
            <div className="rounded-lg border bg-muted/25 p-4"><p className="text-xs text-muted-foreground">Matched</p><p className="mt-1 font-mono text-2xl font-semibold">{preview.total}</p></div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4"><p className="text-xs text-emerald-800">Eligible</p><p className="mt-1 font-mono text-2xl font-semibold text-emerald-900">{preview.eligible}</p></div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4"><p className="text-xs text-amber-900">Suppressed</p><p className="mt-1 font-mono text-2xl font-semibold text-amber-950">{Object.values(preview.suppressed ?? {}).reduce((sum, n) => sum + n, 0)}</p></div>
          </div>
          {Object.keys(preview.suppressed ?? {}).length > 0 && <div className="mx-6 mb-4 rounded-lg border border-amber-200 bg-amber-50/60 p-4"><p className="mb-2 text-xs font-bold uppercase tracking-wider text-amber-950">Suppression breakdown</p><div className="flex flex-wrap gap-2">{Object.entries(preview.suppressed).map(([reason, count]) => <span key={reason} className="rounded-md border border-amber-200 bg-card px-2.5 py-1 text-xs text-amber-950">{reason.replaceAll("_", " ")} <strong className="ml-1 font-mono">{count}</strong></span>)}</div></div>}
          <div className="space-y-3 px-6 pb-5"><div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><MessageSquareText className="h-4 w-4" /> Message samples</div>
            {preview.samples.length === 0 ? <div className="rounded-lg border border-dashed p-7 text-center text-sm text-muted-foreground">No eligible customer samples in this preview. Approval remains your choice.</div> : preview.samples.map((sample, index) => <div key={`${sample.customerName}-${index}`} className="rounded-lg border bg-[#fbfaf7] p-4"><div className="flex flex-wrap justify-between gap-2"><p className="text-sm font-semibold">{sample.customerName}{sample.vehicleInfo ? <span className="ml-2 font-normal text-muted-foreground">{sample.vehicleInfo}</span> : null}</p><span className="font-mono text-[10px] text-muted-foreground">{formatDate(sample.scheduledAt, sample.timeZone)}</span></div>{sample.subject && <p className="mt-3 text-sm font-medium">{sample.subject}</p>}<p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground/80">{sample.body}</p></div>)}
          </div>
          <div className="flex flex-col-reverse justify-between gap-3 border-t bg-muted/20 px-6 py-4 sm:flex-row sm:items-center"><p className="max-w-md text-xs text-muted-foreground">Approving is an explicit staff action. This preview does not send messages.</p><div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setPreviewOpen(false)}>Close preview</Button><Button onClick={approve} disabled={approveCampaign.isPending || preview.eligible < 1} data-testid="button-approve-campaign"><ShieldCheck className="mr-2 h-4 w-4" />{approveCampaign.isPending ? "Approving…" : "Approve campaign"}</Button></div></div>
        </div>
      </div>}
    </div>
  );
}
