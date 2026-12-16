import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useCreateRepairOrder, useGetCustomers, getGetCustomersQueryKey, useGetVehicles, getGetVehiclesQueryKey, useGetEmployees, getGetEmployeesQueryKey, type RepairOrderInput } from "@workspace/api-client-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";

function localTodayInputValue() {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${today.getFullYear()}-${month}-${day}`;
}

const formSchema = z.object({
  customerId: z.string().min(1, "Customer is required"),
  vehicleId: z.string().min(1, "Vehicle is required"),
  assignedToId: z.string().optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  complaint: z.string().optional(),
  mileageIn: z.string().optional().refine((value) => !value || (Number.isFinite(Number(value)) && Number(value) >= 0), "Mileage must be zero or higher"),
  openedAt: z.string().min(1, "Work order date is required"),
  promisedAt: z.string().optional(),
});

export default function RepairOrdersNew() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const searchParams = new URLSearchParams(window.location.search);
  const initialCustomerId = Number(searchParams.get("customerId")) || undefined;
  const initialVehicleId = Number(searchParams.get("vehicleId")) || undefined;
  const skipInitialVehicleReset = useRef(true);

  const { data: customers } = useGetCustomers({ limit: 100 }, { query: { queryKey: getGetCustomersQueryKey({ limit: 100 }) } });
  const { data: employees } = useGetEmployees({ role: "technician" }, { query: { queryKey: getGetEmployeesQueryKey({ role: "technician" }) } });

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      customerId: initialCustomerId ? String(initialCustomerId) : "",
      vehicleId: initialVehicleId ? String(initialVehicleId) : "",
      priority: "normal",
      complaint: "",
      openedAt: localTodayInputValue(),
    },
  });

  const selectedCustomerId = Number(form.watch("customerId")) || undefined;
  const vehicleParams = selectedCustomerId ? { customerId: selectedCustomerId, limit: 100 } : undefined;
  const { data: vehicles } = useGetVehicles(vehicleParams, {
    query: {
      queryKey: getGetVehiclesQueryKey(vehicleParams),
      enabled: !!selectedCustomerId,
    },
  });

  useEffect(() => {
    if (skipInitialVehicleReset.current) {
      skipInitialVehicleReset.current = false;
      return;
    }
    form.resetField("vehicleId");
  }, [selectedCustomerId, form]);

  const createRepairOrder = useCreateRepairOrder();

  function onSubmit(values: z.infer<typeof formSchema>) {
    const payload: RepairOrderInput = {
      customerId: Number(values.customerId),
      vehicleId: Number(values.vehicleId),
      assignedToId: values.assignedToId ? Number(values.assignedToId) : null,
      priority: values.priority,
      complaint: values.complaint || null,
      mileageIn: values.mileageIn ? Number(values.mileageIn) : null,
      openedAt: new Date(`${values.openedAt}T00:00:00.000Z`).toISOString(),
    };
    if (values.promisedAt) {
      payload.promisedAt = new Date(values.promisedAt).toISOString();
    }

    createRepairOrder.mutate(
      { data: payload },
      {
        onSuccess: (data: any) => {
          toast({ title: "Repair order created" });
          setLocation(`/repair-orders/${data.id}`);
        },
        onError: (err: any) => {
          toast({ title: "Error creating repair order", description: err.message, variant: "destructive" });
        },
      }
    );
  }

  const empList = employees ?? [];

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => setLocation("/repair-orders")}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold tracking-tight">New Repair Order</h1>
          <p className="text-sm text-muted-foreground">Create a new job card for the shop floor.</p>
        </div>
      </div>

      <Card className="shadow-sm">
        <CardHeader className="bg-muted/20 border-b pb-3">
          <CardTitle className="text-base">Job Details</CardTitle>
        </CardHeader>
        <CardContent className="pt-5">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <FormField
                  control={form.control}
                  name="customerId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Customer <span className="text-destructive">*</span></FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || undefined}>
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
                      <FormLabel>Vehicle <span className="text-destructive">*</span></FormLabel>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value || undefined}
                        disabled={!selectedCustomerId}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder={selectedCustomerId ? "Select a vehicle" : "Select a customer first"} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {vehicles?.data?.length
                            ? vehicles.data.map(v => (
                              <SelectItem key={v.id} value={String(v.id)}>
                                {v.year} {v.make} {v.model}{v.licensePlate ? ` — ${v.licensePlate}` : ""}
                              </SelectItem>
                            ))
                            : <div className="px-2 py-1.5 text-sm text-muted-foreground">No vehicles for this customer</div>}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="assignedToId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Assign To (Technician)</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || undefined}>
                        <FormControl><SelectTrigger><SelectValue placeholder="Select a technician" /></SelectTrigger></FormControl>
                        <SelectContent>
                          {empList.map(e => <SelectItem key={e.id} value={String(e.id)}>{e.firstName} {e.lastName}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="priority"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Priority</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                        <SelectContent>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="normal">Normal</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="complaint"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Customer Complaint</FormLabel>
                    <FormControl>
                      <Textarea placeholder="Describe what the customer reported..." className="min-h-[90px]" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <FormField
                  control={form.control}
                  name="openedAt"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Work Order Date</FormLabel>
                      <FormControl>
                        <Input type="date" data-testid="input-work-order-date" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="mileageIn"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Mileage In</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          placeholder="e.g. 62400"
                          min={0}
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="promisedAt"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Promised Date</FormLabel>
                      <FormControl>
                        <Input type="date" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setLocation("/repair-orders")}>Cancel</Button>
                <Button type="submit" disabled={createRepairOrder.isPending}>
                  {createRepairOrder.isPending ? "Creating..." : "Create Repair Order"}
                </Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
