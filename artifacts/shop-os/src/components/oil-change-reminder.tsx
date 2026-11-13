import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetReminders, getGetRemindersQueryKey, useCreateReminder, useUpdateReminder,
  type CreateReminderInput,
} from "@workspace/api-client-react";
import { Printer, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";

export function OilChangeReminder({ repairOrderId, customerId, vehicleId, serviceMileage }: {
  repairOrderId: number; customerId: number; vehicleId: number; serviceMileage?: number | null;
}) {
  const { can } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const filters = { repairOrderId, limit: 1 };
  const canView = can("reminders", "view");
  const { data, isLoading, isError, refetch } = useGetReminders(filters, {
    query: {
      queryKey: getGetRemindersQueryKey(filters),
      enabled: canView,
      refetchInterval: 30_000,
    },
  });
  const create = useCreateReminder();
  const update = useUpdateReminder();
  const [editing, setEditing] = useState(false);
  const [dueDate, setDueDate] = useState("");
  const [dueMileage, setDueMileage] = useState("");
  const saved = data?.data[0];
  const pending = create.isPending || update.isPending;
  const editable = saved ? can("reminders", "edit") : can("reminders", "create");

  if (!canView) return null;

  function refresh() {
    client.invalidateQueries({ queryKey: getGetRemindersQueryKey() });
    setEditing(false);
  }

  function fail(error: unknown) {
    toast({
      title: "Could not save oil-change reminder",
      description: error instanceof Error ? error.message : "Please try again.",
      variant: "destructive",
    });
    // A second staff member may have just saved the same reminder.
    refetch();
  }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mileage = Number(dueMileage);
    if (!dueDate || !dueMileage || !Number.isInteger(mileage) || mileage < 0 ||
        (serviceMileage != null && mileage <= serviceMileage)) {
      toast({ title: "Enter a due date and mileage greater than the service mileage", variant: "destructive" });
      return;
    }
    const input: CreateReminderInput = {
      customerId, vehicleId, repairOrderId, serviceType: "Oil Change",
      dueDate, dueMileage: mileage, notes: saved?.notes ?? undefined,
    };
    const callbacks = {
      onSuccess: () => { refresh(); toast({ title: "Next oil change saved", description: "Remember to print the oil-change label." }); },
      onError: fail,
    };
    if (saved) update.mutate({ id: saved.id, data: input }, callbacks);
    else create.mutate({ data: input }, callbacks);
  }

  function markPrinted() {
    if (!saved) return;
    update.mutate({
      id: saved.id,
      data: {
        customerId, vehicleId, repairOrderId, serviceType: "Oil Change",
        dueDate: saved.dueDate, dueMileage: saved.dueMileage ?? null,
        notes: saved.notes ?? undefined, labelPrinted: true,
      },
    }, {
      onSuccess: () => { refresh(); toast({ title: "Oil-change label marked as printed" }); },
      onError: fail,
    });
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Next oil change</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? <p className="text-sm text-muted-foreground">Loading oil-change reminder…</p>
          : isError ? <div role="alert" className="text-sm text-destructive">
            Unable to load the saved reminder. <Button variant="link" onClick={() => refetch()}>Try again</Button>
          </div>
          : <>
            {saved && (
              <div role="status" className={`rounded-md border p-4 space-y-2 ${saved.labelPrinted
                ? "border-green-300 bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200"
                : "border-red-300 bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200"}`}>
                <p className="flex items-center gap-2 font-semibold">
                  {saved.labelPrinted ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <Printer className="h-4 w-4 shrink-0" />}
                  {saved.labelPrinted ? "Oil-change label marked as printed" : "Print oil-change label after the oil change"}
                </p>
                <p className="text-sm">Next due: <strong>{saved.dueDate}</strong> or <strong>{Number(saved.dueMileage).toLocaleString()} miles</strong>, whichever comes first.</p>
                {!saved.labelPrinted && <p className="text-sm">Use these details to print the sticker in your NIIMBOT app. This reminder does not send anything to the printer.</p>}
                {can("reminders", "edit") && !saved.labelPrinted && (
                  <Button variant="outline" onClick={markPrinted} disabled={pending}>Mark label printed</Button>
                )}
              </div>
            )}
            {(!saved || editing) && editable ? (
              <form onSubmit={save} className="space-y-3">
                <p className="text-sm text-muted-foreground">After changing the oil, record the next due date and odometer reading—not the number of miles to add.</p>
                {serviceMileage != null && <p className="text-sm">Service mileage: {serviceMileage.toLocaleString()} mi</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="oil-due-date">Next oil-change date</Label>
                    <Input id="oil-due-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required disabled={pending} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="oil-due-mileage">Next oil-change mileage</Label>
                    <Input id="oil-due-mileage" type="number" min={(serviceMileage ?? -1) + 1} max={2147483647} step={1}
                      value={dueMileage} onChange={(e) => setDueMileage(e.target.value)} placeholder="e.g. 85000" required disabled={pending} />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save next oil change"}</Button>
                  {saved && <Button type="button" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>Cancel</Button>}
                </div>
              </form>
            ) : saved && editable && (
              <Button variant="outline" disabled={pending} onClick={() => {
                setDueDate(saved.dueDate);
                setDueMileage(String(saved.dueMileage ?? ""));
                setEditing(true);
              }}>Edit next oil change</Button>
            )}
            {!saved && !editable && <p className="text-sm text-muted-foreground">No next oil change recorded. Ask a staff member with reminder access to save it.</p>}
          </>}
      </CardContent>
    </Card>
  );
}
