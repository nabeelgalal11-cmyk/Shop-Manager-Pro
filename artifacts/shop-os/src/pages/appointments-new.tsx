import { useLocation } from "wouter";
import { useCreateAppointment, useGetCustomers, getGetCustomersQueryKey, useGetVehicles, getGetVehiclesQueryKey, useGetAppointmentBookingServices, useGetAppointmentBookingResources, getGetAppointmentsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";

function localDateTimeValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const formSchema = z.object({
  customerId: z.coerce.number().min(1, "Customer required"),
  vehicleId: z.coerce.number().optional(),
  bookingServiceId: z.coerce.number().optional(),
  serviceType: z.string().min(1, "Service type required"),
  scheduledAt: z.string().min(1, "Date required"),
  estimatedDuration: z.coerce.number().optional(),
  notes: z.string().optional(),
});

export default function AppointmentsNew() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: customers } = useGetCustomers({ limit: 500 }, { query: { queryKey: getGetCustomersQueryKey({ limit: 500 }) } });
  const { data: vehicles } = useGetVehicles({ limit: 500 }, { query: { queryKey: getGetVehiclesQueryKey({ limit: 500 }) } });
  const { data: bookingServices = [], isLoading: servicesLoading } = useGetAppointmentBookingServices();
  const { data: bookingResources = [] } = useGetAppointmentBookingResources();
  const { can } = useAuth();

  const form = useForm<z.input<typeof formSchema>, unknown, z.output<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      serviceType: "Oil Change",
      scheduledAt: localDateTimeValue(new Date()),
      estimatedDuration: 60,
    },
  });
  const selectedCustomerId = form.watch("customerId");
  const customerVehicles = vehicles?.data?.filter((vehicle) => vehicle.customerId === selectedCustomerId) ?? [];

  const createAppointment = useCreateAppointment();

  function onSubmit(values: z.infer<typeof formSchema>) {
    createAppointment.mutate(
      { data: { ...values, scheduledAt: new Date(values.scheduledAt).toISOString() } },
      {
        onSuccess: () => {
          toast({ title: "Appointment booked" });
          queryClient.invalidateQueries({ queryKey: getGetAppointmentsQueryKey() });
          setLocation("/appointments");
        },
        onError: (error: any) => toast({
          title: "Could not book appointment",
          description: error?.message || "Check the selected customer, vehicle, and date. The selected service may have reached capacity.",
          variant: "destructive",
        }),
      }
    );
  }

  if (!can("appointments", "create")) {
    return <div className="p-4 sm:p-8 max-w-2xl mx-auto"><Card><CardContent className="py-10 text-center text-muted-foreground">You do not have permission to book appointments.</CardContent></Card></div>;
  }

  return (
    <div className="p-4 sm:p-8 max-w-2xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => setLocation("/appointments")}><ArrowLeft className="h-5 w-5" /></Button>
        <h1 className="text-3xl font-bold">New Appointment</h1>
      </div>
      <Card className="shadow-sm border-border">
        <CardContent className="pt-6">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <FormField
                control={form.control}
                name="customerId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Customer</FormLabel>
                    <Select onValueChange={(val) => {
                      field.onChange(Number(val));
                      form.setValue("vehicleId", undefined);
                    }} value={field.value ? String(field.value) : undefined}>
                      <FormControl><SelectTrigger><SelectValue placeholder="Select a customer" /></SelectTrigger></FormControl>
                      <SelectContent>
                        {customers?.data?.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.firstName} {c.lastName}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="vehicleId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Vehicle (Optional)</FormLabel>
                    <Select onValueChange={(val) => field.onChange(Number(val))} value={field.value ? String(field.value) : undefined}>
                      <FormControl><SelectTrigger><SelectValue placeholder="Select a vehicle" /></SelectTrigger></FormControl>
                      <SelectContent>
                        {customerVehicles.map(v => <SelectItem key={v.id} value={String(v.id)}>{v.year} {v.make} {v.model}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField control={form.control} name="serviceType" render={({ field }) => (
                <FormItem><FormLabel>Service Type</FormLabel><FormControl><Input {...field} /></FormControl><FormMessage /></FormItem>
              )} />
              {bookingServices.filter(service => service.active).length > 0 && <FormField control={form.control} name="bookingServiceId" render={({ field }) => (
                <FormItem><FormLabel>Configured service</FormLabel><Select onValueChange={(val) => {
                  const service = bookingServices.find(item => item.id === Number(val));
                  field.onChange(Number(val));
                  if (service) { form.setValue("serviceType", service.name); form.setValue("estimatedDuration", service.durationMinutes); }
                }} value={field.value ? String(field.value) : undefined}>
                  <FormControl><SelectTrigger data-testid="select-appointment-service"><SelectValue placeholder="Choose a configured service"/></SelectTrigger></FormControl>
                  <SelectContent>{bookingServices.filter(service => service.active).map(service => <SelectItem key={service.id} value={String(service.id)}>{service.name} · {service.durationMinutes} min · {service.resourceName || bookingResources.find(resource => resource.id === service.resourceId)?.name || "Resource"}</SelectItem>)}</SelectContent>
                </Select><FormMessage/></FormItem>
              )} />}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField control={form.control} name="scheduledAt" render={({ field }) => (
                  <FormItem><FormLabel>Date & Time</FormLabel><FormControl><Input type="datetime-local" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="estimatedDuration" render={({ field }) => (
                  <FormItem><FormLabel>Est. Duration (mins)</FormLabel><FormControl><Input type="number" {...field} value={field.value == null ? "" : String(field.value)} onChange={event => field.onChange(event.target.value === "" ? undefined : Number(event.target.value))} /></FormControl><FormMessage /></FormItem>
                )} />
              </div>
              <div className="flex justify-end pt-4">
                <Button type="submit" disabled={createAppointment.isPending || servicesLoading} data-testid="button-create-appointment">{createAppointment.isPending ? "Booking…" : "Book Appointment"}</Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}