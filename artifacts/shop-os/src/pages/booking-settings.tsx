import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import {
  getGetAppointmentBookingResourcesQueryKey, getGetAppointmentBookingServicesQueryKey,
  getGetAppointmentBookingSettingsQueryKey, useCreateAppointmentBookingResource,
  useCreateAppointmentBookingService, useDeleteAppointmentBookingResource,
  useDeleteAppointmentBookingService, useGetAppointmentBookingResources,
  useGetAppointmentBookingServices, useGetAppointmentBookingSettings,
  useUpdateAppointmentBookingResource, useUpdateAppointmentBookingService,
  useUpdateAppointmentBookingSettings,
} from "@workspace/api-client-react";
import type { AppointmentBookingResourceInput, AppointmentBookingServiceInput, AppointmentBookingSettingsInput } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { CalendarDays, Copy, ExternalLink, Plus, Save, Settings2, Trash2, Wrench } from "lucide-react";

const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const defaults: AppointmentBookingSettingsInput = {
  enabled: false, timeZone: "America/New_York",
  workingHours: Object.fromEntries(days.map(d => [d, d === "saturday" ? [{ start: "08:00", end: "13:00" }] : d === "sunday" ? [] : [{ start: "08:00", end: "17:00" }]])),
  holidays: [], minimumLeadMinutes: 120, maximumDaysAhead: 60, slotIntervalMinutes: 30, holdMinutes: 10, confirmationPolicy: "request", defaultResourceId: null,
};

function ResourceForm({ onSave, saving }: { onSave: (value: AppointmentBookingResourceInput) => void; saving: boolean }) {
  const form = useForm<AppointmentBookingResourceInput>({ defaultValues: { name: "", capacity: 1, active: true } });
  return <Form {...form}><form className="flex flex-wrap items-end gap-3" onSubmit={form.handleSubmit(onSave)}>
    <FormField control={form.control} name="name" rules={{ required: "Name is required" }} render={({ field }) => <FormItem className="min-w-48 flex-1"><FormLabel>Resource name</FormLabel><FormControl><Input data-testid="input-resource-name" placeholder="e.g. Service bay 1" {...field}/></FormControl><FormMessage/></FormItem>}/>
    <FormField control={form.control} name="capacity" render={({ field }) => <FormItem className="w-28"><FormLabel>Capacity</FormLabel><FormControl><Input data-testid="input-resource-capacity" type="number" min="1" max="50" {...field} onChange={e=>field.onChange(Number(e.target.value))}/></FormControl><FormMessage/></FormItem>}/>
    <Button type="submit" disabled={saving} data-testid="button-add-resource"><Plus className="mr-2 h-4 w-4"/>Add resource</Button>
  </form></Form>;
}

function ServiceForm({ resources, onSave, saving }: { resources: { id: number; name: string }[]; onSave: (value: AppointmentBookingServiceInput) => void; saving: boolean }) {
  const form = useForm<AppointmentBookingServiceInput>({ defaultValues: { resourceId: resources[0]?.id || 0, name: "", description: "", durationMinutes: 60, isPublic: true, active: true, sortOrder: 0 } });
  useEffect(()=>{ if (resources.length && !form.getValues("resourceId")) form.setValue("resourceId", resources[0].id); }, [resources, form]);
  return <Form {...form}><form className="grid gap-3 sm:grid-cols-2" onSubmit={form.handleSubmit(onSave)}>
    <FormField control={form.control} name="name" rules={{ required: "Service name is required" }} render={({field})=><FormItem><FormLabel>Service name</FormLabel><FormControl><Input data-testid="input-service-name" placeholder="Diagnostic inspection" {...field}/></FormControl><FormMessage/></FormItem>}/>
    <FormField control={form.control} name="resourceId" render={({field})=><FormItem><FormLabel>Assigned resource</FormLabel><Select onValueChange={v=>field.onChange(Number(v))} value={String(field.value)}><FormControl><SelectTrigger data-testid="select-service-resource"><SelectValue placeholder="Choose resource"/></SelectTrigger></FormControl><SelectContent>{resources.map(r=><SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>)}</SelectContent></Select><FormMessage/></FormItem>}/>
    <FormField control={form.control} name="description" render={({field})=><FormItem><FormLabel>Description</FormLabel><FormControl><Input data-testid="input-service-description" {...field} value={field.value || ""}/></FormControl><FormMessage/></FormItem>}/>
    <FormField control={form.control} name="durationMinutes" render={({field})=><FormItem><FormLabel>Duration · minutes</FormLabel><FormControl><Input data-testid="input-service-duration" type="number" min="5" max="1440" {...field} onChange={e=>field.onChange(Number(e.target.value))}/></FormControl><FormMessage/></FormItem>}/>
    <FormField control={form.control} name="isPublic" render={({field})=><FormItem className="flex items-center justify-between rounded-lg border p-3"><FormLabel>Show in online booking</FormLabel><FormControl><Switch data-testid="switch-service-public" checked={field.value} onCheckedChange={field.onChange}/></FormControl></FormItem>}/>
    <FormField control={form.control} name="active" render={({field})=><FormItem className="flex items-center justify-between rounded-lg border p-3"><FormLabel>Service active</FormLabel><FormControl><Switch data-testid="switch-service-active" checked={field.value} onCheckedChange={field.onChange}/></FormControl></FormItem>}/>
    <Button type="submit" disabled={saving || !resources.length} className="sm:col-span-2" data-testid="button-add-service"><Plus className="mr-2 h-4 w-4"/>Add service</Button>
  </form></Form>;
}

export default function BookingSettings() {
  const { toast } = useToast(); const qc = useQueryClient();
  const { can } = useAuth();
  const settingsQ = useGetAppointmentBookingSettings();
  const resourcesQ = useGetAppointmentBookingResources();
  const servicesQ = useGetAppointmentBookingServices();
  const settings = useMemo(()=>({...defaults, ...(settingsQ.data || {})}),[settingsQ.data]);
  const [holiday, setHoliday] = useState("");
  const form = useForm<AppointmentBookingSettingsInput>({ defaultValues: defaults });
  useEffect(()=>{ if(settingsQ.data) form.reset({...settings,slotIntervalMinutes:settings.slotIntervalMinutes as AppointmentBookingSettingsInput["slotIntervalMinutes"]}); },[settings,settingsQ.data,form]);
  const refresh=()=>{ qc.invalidateQueries({queryKey:getGetAppointmentBookingSettingsQueryKey()}); qc.invalidateQueries({queryKey:getGetAppointmentBookingResourcesQueryKey()}); qc.invalidateQueries({queryKey:getGetAppointmentBookingServicesQueryKey()}); };
  const save=useUpdateAppointmentBookingSettings();
  const addResource=useCreateAppointmentBookingResource(), editResource=useUpdateAppointmentBookingResource(), removeResource=useDeleteAppointmentBookingResource();
  const addService=useCreateAppointmentBookingService(), editService=useUpdateAppointmentBookingService(), removeService=useDeleteAppointmentBookingService();
  const resourceList=resourcesQ.data || []; const serviceList=servicesQ.data || [];
  const publicUrl=`${window.location.origin}/book`;
  const error=(e:unknown)=>toast({title:"Could not save changes",description:e instanceof Error?e.message:"Please try again.",variant:"destructive"});
  if (!can("appointments", "edit")) return <div className="mx-auto max-w-3xl p-6 sm:p-10"><Card><CardContent className="py-12 text-center"><h1 className="text-2xl font-bold">Manager access required</h1><p className="mt-2 text-muted-foreground">Booking preferences can only be changed by staff with appointment edit access.</p></CardContent></Card></div>;
  if(settingsQ.isLoading || resourcesQ.isLoading || servicesQ.isLoading) return <div className="mx-auto max-w-5xl p-6 space-y-4"><div className="h-12 w-64 animate-pulse rounded bg-muted"/><div className="h-72 animate-pulse rounded-xl bg-muted"/></div>;
  if(settingsQ.isError || resourcesQ.isError || servicesQ.isError) return <div className="mx-auto max-w-4xl p-8"><Card><CardContent className="py-10 text-center"><p className="mb-4">Booking setup could not load.</p><Button onClick={()=>{settingsQ.refetch();resourcesQ.refetch();servicesQ.refetch();}} data-testid="button-retry-booking-settings">Retry</Button></CardContent></Card></div>;
  return <div className="mx-auto max-w-6xl space-y-7 p-4 sm:p-8">
    <header className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-primary"><Settings2 className="h-4 w-4"/> Booking control room</p><h1 className="text-4xl font-bold">Online appointments</h1><p className="mt-1 text-muted-foreground">Set the rules before customers see a time slot.</p></div>
      <Badge className={settings.enabled?"bg-emerald-700":"bg-secondary text-secondary-foreground"} data-testid="status-booking-enabled">{settings.enabled?"Booking live":"Booking disabled"}</Badge>
    </header>
    <Form {...form}><form onSubmit={form.handleSubmit(values=>save.mutate({data:values},{onSuccess:()=>{refresh();toast({title:"Booking preferences saved"});},onError:error}))} className="space-y-6">
      <Card className="border-l-4 border-l-primary"><CardHeader><CardTitle className="flex items-center justify-between gap-3"><span>Booking preferences</span><FormField control={form.control} name="enabled" render={({field})=><FormItem className="flex items-center gap-3"><FormLabel className="text-sm">{field.value?"Accepting online bookings":"Online booking off"}</FormLabel><FormControl><Switch data-testid="switch-booking-enabled" checked={field.value} onCheckedChange={field.onChange}/></FormControl></FormItem>}/></CardTitle></CardHeader>
        <CardContent className="grid gap-x-8 gap-y-5 md:grid-cols-2">
          <FormField control={form.control} name="timeZone" render={({field})=><FormItem><FormLabel>Shop time zone</FormLabel><FormControl><Input data-testid="input-booking-timezone" {...field}/></FormControl><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="confirmationPolicy" render={({field})=><FormItem><FormLabel>New booking policy</FormLabel><Select onValueChange={field.onChange} value={field.value}><FormControl><SelectTrigger data-testid="select-confirmation-policy"><SelectValue/></SelectTrigger></FormControl><SelectContent><SelectItem value="request">Request · staff approves</SelectItem><SelectItem value="confirm">Confirm automatically</SelectItem></SelectContent></Select><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="minimumLeadMinutes" render={({field})=><FormItem><FormLabel>Minimum lead time · minutes</FormLabel><FormControl><Input type="number" min="0" data-testid="input-minimum-lead" {...field} onChange={e=>field.onChange(Number(e.target.value))}/></FormControl><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="maximumDaysAhead" render={({field})=><FormItem><FormLabel>Advance booking window · days</FormLabel><FormControl><Input type="number" min="1" max="180" data-testid="input-advance-window" {...field} onChange={e=>field.onChange(Number(e.target.value))}/></FormControl><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="slotIntervalMinutes" render={({field})=><FormItem><FormLabel>Slot interval</FormLabel><Select onValueChange={v=>field.onChange(Number(v))} value={String(field.value)}><FormControl><SelectTrigger data-testid="select-slot-interval"><SelectValue/></SelectTrigger></FormControl><SelectContent>{[15,30,60].map(n=><SelectItem key={n} value={String(n)}>{n} minutes</SelectItem>)}</SelectContent></Select><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="holdMinutes" render={({field})=><FormItem><FormLabel>Customer hold duration · minutes</FormLabel><FormControl><Input type="number" min="1" max="30" data-testid="input-hold-duration" {...field} onChange={e=>field.onChange(Number(e.target.value))}/></FormControl><FormMessage/></FormItem>}/>
          <FormField control={form.control} name="defaultResourceId" render={({field})=><FormItem><FormLabel>Default resource</FormLabel><Select onValueChange={v=>field.onChange(v==="none"?null:Number(v))} value={field.value?String(field.value):"none"}><FormControl><SelectTrigger data-testid="select-default-resource"><SelectValue placeholder="Choose a resource"/></SelectTrigger></FormControl><SelectContent><SelectItem value="none">No default</SelectItem>{resourceList.filter(r=>r.active).map(r=><SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>)}</SelectContent></Select><FormMessage/></FormItem>}/>
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle>Working hours &amp; closures</CardTitle></CardHeader><CardContent className="space-y-4">
        <div className="divide-y rounded-lg border">{days.map(day=><div className="grid grid-cols-[90px_1fr] items-center gap-4 p-3 sm:grid-cols-[130px_1fr]" key={day}><span className="text-sm font-semibold capitalize">{day}</span><FormField control={form.control} name={`workingHours.${day}`} render={({field})=><FormItem className="m-0"><FormControl><div className="flex flex-wrap items-center gap-2"><Input data-testid={`input-hours-start-${day}`} type="time" className="w-32" value={field.value?.[0]?.start||""} onChange={e=>field.onChange(e.target.value?[{start:e.target.value,end:field.value?.[0]?.end||"17:00"}]:[])}/><span className="text-muted-foreground">to</span><Input data-testid={`input-hours-end-${day}`} type="time" className="w-32" value={field.value?.[0]?.end||""} onChange={e=>field.onChange(field.value?.length?[{start:field.value[0].start,end:e.target.value}]:[])}/><Button type="button" variant="ghost" size="sm" onClick={()=>field.onChange([])} data-testid={`button-close-${day}`}>Closed</Button></div></FormControl></FormItem>}/></div>)}</div>
        <div className="flex flex-col gap-3 sm:flex-row"><Input data-testid="input-holiday-date" type="date" value={holiday} onChange={e=>setHoliday(e.target.value)} className="sm:max-w-xs"/><Button type="button" variant="outline" disabled={!holiday} onClick={()=>{form.setValue("holidays",[...new Set([...form.getValues("holidays"),holiday])]);setHoliday("");}} data-testid="button-add-holiday"><Plus className="mr-2 h-4 w-4"/>Add closure</Button></div>
        <div className="flex flex-wrap gap-2">{form.watch("holidays").map(date=><Badge key={date} variant="secondary" className="gap-2">{date}<button type="button" aria-label={`Remove ${date}`} onClick={()=>form.setValue("holidays",form.getValues("holidays").filter(d=>d!==date))} data-testid={`button-remove-holiday-${date}`}><Trash2 className="h-3 w-3"/></button></Badge>)}</div>
      </CardContent></Card>
      <div className="flex justify-end"><Button type="submit" size="lg" disabled={save.isPending} data-testid="button-save-booking-settings"><Save className="mr-2 h-4 w-4"/>{save.isPending?"Saving…":"Save booking settings"}</Button></div>
    </form></Form>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><CalendarDays className="h-5 w-5 text-primary"/>Resources &amp; capacity</CardTitle></CardHeader><CardContent className="space-y-4">
      {!resourceList.length&&<div className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground" data-testid="empty-booking-resources">Add at least one active bay or team resource before offering appointments.</div>}
      <div className="grid gap-2 md:grid-cols-2">{resourceList.map(r=><div key={r.id} className="flex items-center justify-between gap-3 rounded-lg border bg-background p-3" data-testid={`resource-row-${r.id}`}><div><div className="font-semibold">{r.name}</div><div className="text-xs text-muted-foreground">Capacity {r.capacity} · {r.active?"Active":"Inactive"}</div></div><div className="flex items-center gap-2"><Button size="sm" variant="outline" onClick={()=>editResource.mutate({id:r.id,data:{name:r.name,capacity:r.capacity,active:!r.active}},{onSuccess:refresh,onError:error})} data-testid={`button-toggle-resource-${r.id}`}>{r.active?"Pause":"Activate"}</Button><Button size="sm" variant="ghost" onClick={()=>{const name=window.prompt("Resource name",r.name);if(name===null)return;const capacity=window.prompt("Appointment capacity",String(r.capacity));if(capacity===null)return;const parsed=Number(capacity);if(!Number.isInteger(parsed)||parsed<1||parsed>50){toast({title:"Capacity must be between 1 and 50",variant:"destructive"});return;}editResource.mutate({id:r.id,data:{name:name.trim()||r.name,capacity:parsed,active:r.active}},{onSuccess:refresh,onError:error});}} data-testid={`button-edit-resource-${r.id}`}>Edit details</Button><Button size="icon" variant="ghost" onClick={()=>removeResource.mutate({id:r.id},{onSuccess:refresh,onError:error})} aria-label="Delete resource" data-testid={`button-delete-resource-${r.id}`}><Trash2 className="h-4 w-4"/></Button></div></div>)}</div>
      <ResourceForm saving={addResource.isPending} onSave={value=>addResource.mutate({data:value},{onSuccess:refresh,onError:error})}/>
    </CardContent></Card>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Wrench className="h-5 w-5 text-primary"/>Bookable services</CardTitle></CardHeader><CardContent className="space-y-4">
      {!serviceList.length&&<div className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground" data-testid="empty-booking-services">Create services and choose which ones customers can book online.</div>}
      <div className="space-y-2">{serviceList.map(s=><div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3" data-testid={`service-row-${s.id}`}><div><div className="font-semibold">{s.name} <span className="font-normal text-muted-foreground">· {s.durationMinutes} min</span></div><p className="text-xs text-muted-foreground">{s.resourceName||resourceList.find(r=>r.id===s.resourceId)?.name||"Resource"} · {s.isPublic?"Online":"Staff only"} · {s.active?"Active":"Inactive"}</p></div><div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>editService.mutate({id:s.id,data:{resourceId:s.resourceId,name:s.name,description:s.description||"",durationMinutes:s.durationMinutes,isPublic:!s.isPublic,active:s.active,sortOrder:s.sortOrder}},{onSuccess:refresh,onError:error})} data-testid={`button-toggle-service-public-${s.id}`}>{s.isPublic?"Hide online":"Show online"}</Button><Button size="sm" variant="outline" onClick={()=>editService.mutate({id:s.id,data:{resourceId:s.resourceId,name:s.name,description:s.description||"",durationMinutes:s.durationMinutes,isPublic:s.isPublic,active:!s.active,sortOrder:s.sortOrder}},{onSuccess:refresh,onError:error})} data-testid={`button-toggle-service-active-${s.id}`}>{s.active?"Pause":"Activate"}</Button><Button size="sm" variant="ghost" onClick={()=>{const name=window.prompt("Service name",s.name);if(name===null)return;const duration=window.prompt("Duration in minutes",String(s.durationMinutes));if(duration===null)return;const parsed=Number(duration);if(!Number.isInteger(parsed)||parsed<5||parsed>1440){toast({title:"Duration must be between 5 and 1440 minutes",variant:"destructive"});return;}editService.mutate({id:s.id,data:{resourceId:s.resourceId,name:name.trim()||s.name,description:s.description||"",durationMinutes:parsed,isPublic:s.isPublic,active:s.active,sortOrder:s.sortOrder}},{onSuccess:refresh,onError:error});}} data-testid={`button-edit-service-${s.id}`}>Edit details</Button><Button size="icon" variant="ghost" aria-label="Delete service" onClick={()=>removeService.mutate({id:s.id},{onSuccess:refresh,onError:error})} data-testid={`button-delete-service-${s.id}`}><Trash2 className="h-4 w-4"/></Button></div></div>)}</div>
      {resourceList.length>0&&<ServiceForm resources={resourceList.filter(r=>r.active)} saving={addService.isPending} onSave={value=>addService.mutate({data:value},{onSuccess:refresh,onError:error})}/>}
    </CardContent></Card>
    <Card className="bg-secondary/50"><CardHeader><CardTitle>Put booking on your website</CardTitle></CardHeader><CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Share this direct link, or embed the booking page in a site you manage. This does not connect an external booking provider.</p>
      <div className="flex flex-wrap gap-2"><Input readOnly value={publicUrl} data-testid="input-public-booking-url" className="max-w-xl bg-background"/><Button variant="outline" onClick={()=>navigator.clipboard?.writeText(publicUrl)} data-testid="button-copy-booking-url"><Copy className="mr-2 h-4 w-4"/>Copy link</Button><Button variant="outline" asChild><a href={publicUrl} target="_blank" rel="noreferrer" data-testid="link-open-booking"><ExternalLink className="mr-2 h-4 w-4"/>Preview page</a></Button></div>
      <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs text-slate-100" data-testid="text-embed-snippet">{`<iframe src="${publicUrl}" title="Book an appointment with 915motors" width="100%" height="760" style="border:0"></iframe>`}</pre>
    </CardContent></Card>
  </div>;
}
