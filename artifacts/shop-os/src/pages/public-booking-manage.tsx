import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetPublicAppointmentAvailabilityQueryKey,
  getGetPublicAppointmentBookingQueryKey,
  useGetPublicAppointmentAvailability,
  useGetPublicAppointmentBooking,
  useManagePublicAppointmentBooking,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { CalendarClock, Check, ShieldCheck, Wrench } from "lucide-react";

function dateKeyInZone(date:Date,timeZone:string){const p=new Intl.DateTimeFormat("en-US",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);const v=(k:string)=>p.find(x=>x.type===k)?.value||"00";return `${v("year")}-${v("month")}-${v("day")}`;}
function addDays(dateKey:string,days:number){if(!dateKey)return "";const [y,m,d]=dateKey.split("-").map(Number);return new Date(Date.UTC(y,m-1,d+days)).toISOString().slice(0,10);}
export default function PublicBookingManage(){
  const [match,params]=useRoute("/book/manage/:token"); const token=match?params.token:"";
  const queryKey=getGetPublicAppointmentBookingQueryKey(token);
  const bookingQ=useGetPublicAppointmentBooking(token,{query:{enabled:!!token,queryKey}});
  const booking=bookingQ.data; const [day,setDay]=useState("");const [startsAt,setStartsAt]=useState("");
  const [cancelConfirm,setCancelConfirm]=useState(false);const [complete,setComplete]=useState("");const [emailSent,setEmailSent]=useState<boolean|null>(null);
  const {toast}=useToast();const qc=useQueryClient();const manage=useManagePublicAppointmentBooking();
  const today=booking?dateKeyInZone(new Date(),booking.timeZone):"";
  useEffect(()=>{if(today&&!day)setDay(today);},[today,day]);
  const availabilityParams={serviceId:booking?.serviceId||0,from:day||today,to:addDays(day||today,1)};
  const availabilityQ=useGetPublicAppointmentAvailability(availabilityParams,{query:{enabled:!!booking?.canReschedule&&!!booking.serviceId&&!!day,queryKey:getGetPublicAppointmentAvailabilityQueryKey(availabilityParams)}});
  const submit=(action:"cancel"|"reschedule")=>manage.mutate({token,data:{action,...(action==="reschedule"?{startsAt}:{})}},{onSuccess:r=>{setComplete(r.message|| (action==="cancel"?"Appointment cancelled.":"Appointment rescheduled."));setEmailSent(r.emailSent??false);setCancelConfirm(false);qc.invalidateQueries({queryKey});},onError:e=>toast({title:"We could not update this appointment",description:e instanceof Error?e.message:"This secure link may have expired, or the requested time is unavailable.",variant:"destructive"})});
  const frame=<main className="min-h-[100dvh] bg-[linear-gradient(145deg,hsl(var(--background)),hsl(var(--accent)))] px-4 py-8 sm:px-6"><div className="mx-auto max-w-2xl">
    <header className="mb-8 flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-lg bg-primary font-bold text-primary-foreground">915</div><div><p className="font-bold">915motors</p><p className="text-xs text-muted-foreground">Secure appointment management</p></div></header>
    {bookingQ.isLoading?<div className="animate-pulse space-y-4"><div className="h-10 w-48 rounded bg-muted"/><div className="h-72 rounded-2xl bg-muted"/></div>
    :bookingQ.isError||!booking?<Card><CardContent className="py-12 text-center"><ShieldCheck className="mx-auto h-8 w-8 text-muted-foreground"/><h1 className="mt-4 text-2xl font-bold">This link is unavailable</h1><p className="mt-2 text-sm text-muted-foreground">The secure appointment link may have expired or is no longer valid.</p><Button variant="outline" className="mt-5" onClick={()=>bookingQ.refetch()} data-testid="button-retry-manage">Try again</Button></CardContent></Card>
    :<Card className="overflow-hidden"><CardHeader className="border-b bg-card p-6"><Badge variant="secondary" data-testid="status-managed-booking">{booking.status.replaceAll("_"," ")}</Badge><CardTitle className="mt-3 text-3xl">Your appointment</CardTitle></CardHeader><CardContent className="space-y-6 p-6">
       {complete?<div className="rounded-xl border border-emerald-300 bg-emerald-50 p-5 text-emerald-950" data-testid="status-manage-success"><Check className="mb-2 h-5 w-5"/><p className="font-semibold">{complete}</p>{emailSent===false&&<p className="mt-2 text-sm" data-testid="status-manage-email-unavailable">We could not send an email update. Keep this page for your records.</p>}</div>:null}
      <div className="rounded-xl bg-secondary/55 p-5"><p className="flex items-center gap-2 font-semibold"><Wrench className="h-4 w-4 text-primary"/>{booking.serviceType}</p><p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"><CalendarClock className="h-4 w-4"/>{new Intl.DateTimeFormat("en-US",{weekday:"long",month:"long",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZone:booking.timeZone}).format(new Date(booking.scheduledAt))}</p><p className="mt-2 text-xs text-muted-foreground">Estimated duration · {booking.estimatedDuration} minutes · {booking.timeZone}</p></div>
      {booking.message&&<p className="text-sm text-muted-foreground" data-testid="text-manage-message">{booking.message}</p>}
      {(booking.canReschedule||booking.canCancel)&&!complete&&<div className="space-y-5">
         {booking.canReschedule&&<div className="space-y-3 rounded-xl border p-4"><h2 className="font-semibold">Choose a new time · {booking.timeZone}</h2><Input type="date" value={day} min={today} onChange={e=>{setDay(e.target.value);setStartsAt("");}} data-testid="input-reschedule-date"/>
           {availabilityQ.isLoading?<div className="h-16 animate-pulse rounded bg-muted"/>:availabilityQ.isError?<div className="text-sm text-destructive" data-testid="status-reschedule-availability-error">Available times could not load. Choose another date or try again.</div>:!availabilityQ.data?.slots.length?<p className="text-sm text-muted-foreground" data-testid="empty-reschedule-availability">No available times on this day.</p>:<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{availabilityQ.data.slots.map(slot=><button type="button" key={slot.startsAt} onClick={()=>setStartsAt(slot.startsAt)} className={`rounded-md border px-3 py-2 text-sm ${startsAt===slot.startsAt?"border-primary bg-primary text-primary-foreground":"hover:bg-accent"}`} data-testid={`button-reschedule-time-${slot.startsAt}`}>{new Intl.DateTimeFormat("en-US",{hour:"numeric",minute:"2-digit",timeZone:booking.timeZone}).format(new Date(slot.startsAt))}</button>)}</div>}
           <Button variant="outline" disabled={!startsAt||manage.isPending} onClick={()=>submit("reschedule")} data-testid="button-reschedule-booking">Reschedule appointment</Button></div>}
        {booking.canCancel&&<div className="rounded-xl border border-destructive/20 p-4"><h2 className="font-semibold">Cancel appointment</h2><p className="mt-1 text-sm text-muted-foreground">This will release your appointment time.</p>{!cancelConfirm?<Button variant="outline" className="mt-3 text-destructive" onClick={()=>setCancelConfirm(true)} data-testid="button-start-cancel">Cancel appointment</Button>:<div className="mt-3 flex flex-wrap gap-2"><Button variant="destructive" disabled={manage.isPending} onClick={()=>submit("cancel")} data-testid="button-confirm-cancel">{manage.isPending?"Updating…":"Confirm cancellation"}</Button><Button variant="ghost" onClick={()=>setCancelConfirm(false)} data-testid="button-keep-appointment">Keep appointment</Button></div>}</div>}
      </div>}
      {!booking.canCancel&&!booking.canReschedule&&!complete&&<p className="rounded-lg border p-4 text-sm text-muted-foreground" data-testid="status-management-closed">Changes are not available for this appointment. Please contact the shop.</p>}
      <p className="border-t pt-4 text-xs text-muted-foreground">Questions? Contact the shop directly. This page is private to anyone with your secure link.</p>
    </CardContent></Card>}
  </div></main>;
  return frame;
}
