import { useGetAppointments, getGetAppointmentsQueryKey } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Plus, Globe2, Users2, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";

const PAGE_SIZE = 50;

export default function Appointments() {
  const [, setLocation] = useLocation();
  const [page, setPage] = useState(1);
  const { can } = useAuth();
  const { data, isLoading, isError, refetch } = useGetAppointments({ limit: PAGE_SIZE, page }, { query: { queryKey: getGetAppointmentsQueryKey({ limit: PAGE_SIZE, page }) } });
  const items = Array.isArray(data) ? data : data?.data || [];
  const total = Array.isArray(data) ? items.length : (data?.total ?? items.length);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="mb-1 text-xs font-bold uppercase tracking-[.17em] text-primary">Service calendar</p>
          <h1 className="text-4xl font-bold">Appointments</h1>
          <p className="mt-1 text-muted-foreground">A clear view of every shop visit, wherever it started.</p>
        </div>
        <div className="flex gap-2">{can("appointments", "edit") && <Button variant="outline" onClick={() => setLocation("/appointments/booking-settings")} data-testid="button-booking-settings">Booking settings</Button>}{can("appointments", "create") && <Button onClick={() => setLocation("/appointments/new")} data-testid="button-new-appointment"><Plus className="mr-2 h-4 w-4" /> New Appointment</Button>}</div>
      </div>
      <Card className="shadow-sm border-border">
        <Table>
          <TableHeader><TableRow><TableHead>Date / time</TableHead><TableHead>Customer</TableHead><TableHead>Service</TableHead><TableHead>Booked via</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>
            {isLoading && Array.from({length:5},(_,i)=><TableRow key={i}><TableCell colSpan={5}><div className="h-6 animate-pulse rounded bg-muted"/></TableCell></TableRow>)}
            {isError && <TableRow><TableCell colSpan={5} className="py-12 text-center"><AlertCircle className="mx-auto mb-2 h-5 w-5 text-destructive"/><p>Appointments could not load.</p><Button variant="link" onClick={()=>refetch()} data-testid="button-retry-appointments">Retry</Button></TableCell></TableRow>}
            {items.map(apt => (
              <TableRow key={apt.id} data-testid={`row-appointment-${apt.id}`} className="cursor-pointer transition-colors hover:bg-muted/50" onClick={() => setLocation(`/appointments/${apt.id}`)}>
                <TableCell className="font-medium" data-testid={`text-appointment-time-${apt.id}`}>{new Date(apt.scheduledAt).toLocaleString()}</TableCell>
                <TableCell data-testid={`text-appointment-customer-${apt.id}`}>{apt.customer?.firstName} {apt.customer?.lastName}</TableCell>
                <TableCell>{apt.serviceType}{apt.estimatedDuration? <span className="ml-2 text-xs text-muted-foreground">{apt.estimatedDuration} min</span>:null}</TableCell>
                <TableCell><Badge variant="outline" className="gap-1.5" data-testid={`status-appointment-source-${apt.id}`}>{apt.bookingSource==="website"?<><Globe2 className="h-3 w-3"/>Website</>:<><Users2 className="h-3 w-3"/>Staff</>}</Badge></TableCell>
                <TableCell>
                  <Badge
                    variant={apt.status === "pending" ? "default" : "outline"}
                    className={`capitalize ${apt.status === "pending" ? "bg-amber-700 text-white hover:bg-amber-700" : ""}`}
                    data-testid={`status-appointment-${apt.id}`}
                  >
                    {apt.status === "pending" ? "Pending request" : apt.status.replaceAll('_', ' ')}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
            {items.length === 0 && !isLoading && (
              <TableRow>
                <TableCell colSpan={5} className="h-28 text-center text-muted-foreground" data-testid="empty-appointments">No appointments yet. New bookings will appear here.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-muted-foreground">Page {page} of {totalPages} · {total} appointments</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || isLoading} onClick={() => setPage((current) => current - 1)}>
            <ChevronLeft className="mr-1 h-4 w-4" /> Previous
          </Button>
          <Button variant="outline" size="sm" disabled={page >= totalPages || isLoading} onClick={() => setPage((current) => current + 1)}>
            Next <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}