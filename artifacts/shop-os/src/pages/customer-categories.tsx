import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter
} from "@/components/ui/dialog";
import { Plus, Pencil, Trash2, Tags } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/useAuth";

const API = "/api/customer-categories";

async function apiFetch(url: string, opts?: RequestInit) {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) throw new Error(await r.text());
  if (r.status === 204) return null;
  return r.json();
}

interface Category {
  id: number;
  name: string;
  description: string | null;
  laborRate: string;
  partsMarkup: string;
  minimumMarginPct: string;
  customerCount: number;
}

const defaultForm = { name: "", description: "", laborRate: "120", partsMarkup: "0", minimumMarginPct: "0" };

export default function CustomerCategories() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [form, setForm] = useState(defaultForm);
  const [pricingCategory, setPricingCategory] = useState<Category | null>(null);
  const [partForm, setPartForm] = useState({ minCost: "0", maxCostExclusive: "", markupPct: "0", minimumMarginPct: "0", effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: "" });
  const [laborForm, setLaborForm] = useState({ hourlyRate: "120", minimumMarginPct: "0", effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: "" });

  const { data = [], isLoading } = useQuery<Category[]>({
    queryKey: [API],
    queryFn: () => apiFetch(API),
  });
  const rulesUrl = pricingCategory ? `${API}/${pricingCategory.id}/pricing-rules` : "";
  const { data: rules, isLoading: rulesLoading } = useQuery<{ parts: any[]; labor: any[] }>({
    queryKey: [rulesUrl],
    queryFn: () => apiFetch(rulesUrl),
    enabled: !!pricingCategory,
  });

  const save = useMutation({
    mutationFn: (cat: any) =>
      editing
        ? apiFetch(`${API}/${editing.id}`, { method: "PUT", body: JSON.stringify(cat) })
        : apiFetch(API, { method: "POST", body: JSON.stringify(cat) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: [API] }); closeDialog(); },
  });

  const remove = useMutation({
    mutationFn: (id: number) => apiFetch(`${API}/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [API] }),
  });
  const addPartRule = useMutation({
    mutationFn: () => apiFetch(`${API}/${pricingCategory!.id}/parts-pricing-rules`, {
      method: "POST",
      body: JSON.stringify({
        ...partForm,
        maxCostExclusive: partForm.maxCostExclusive || null,
        effectiveTo: partForm.effectiveTo || null,
        minCost: Number(partForm.minCost),
        markupPct: Number(partForm.markupPct),
        minimumMarginPct: Number(partForm.minimumMarginPct),
      }),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [rulesUrl] });
      setPartForm((form) => ({ ...form, minCost: form.maxCostExclusive || "0", maxCostExclusive: "" }));
    },
  });
  const addLaborRule = useMutation({
    mutationFn: () => apiFetch(`${API}/${pricingCategory!.id}/labor-pricing-rules`, {
      method: "POST",
      body: JSON.stringify({
        ...laborForm,
        effectiveTo: laborForm.effectiveTo || null,
        hourlyRate: Number(laborForm.hourlyRate),
        minimumMarginPct: Number(laborForm.minimumMarginPct),
      }),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [rulesUrl] }),
  });
  const deleteRule = useMutation({
    mutationFn: ({ kind, id }: { kind: "parts" | "labor"; id: number }) =>
      apiFetch(`${API}/${pricingCategory!.id}/${kind}-pricing-rules/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [rulesUrl] }),
  });

  function openNew() {
    setEditing(null);
    setForm(defaultForm);
    setOpen(true);
  }

  function openEdit(cat: Category) {
    setEditing(cat);
    setForm({ name: cat.name, description: cat.description || "", laborRate: cat.laborRate, partsMarkup: cat.partsMarkup, minimumMarginPct: cat.minimumMarginPct || "0" });
    setOpen(true);
  }

  function closeDialog() { setOpen(false); setEditing(null); setForm(defaultForm); }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    save.mutate({ ...form, laborRate: Number(form.laborRate), partsMarkup: Number(form.partsMarkup), minimumMarginPct: Number(form.minimumMarginPct) });
  }

  return (
    <div className="p-8 max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center">
            <Tags className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Customer Categories</h1>
            <p className="text-muted-foreground">Define pricing tiers for different customer groups.</p>
          </div>
        </div>
        <Button onClick={openNew}><Plus className="mr-2 h-4 w-4" /> New Category</Button>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {data.map(cat => (
          <Card key={cat.id} className="border-border">
            <CardContent className="pt-4 pb-3">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">
                {cat.name}
              </p>
              <p className="text-2xl font-bold mt-1">${Number(cat.laborRate).toFixed(2)}<span className="text-sm font-normal text-muted-foreground">/hr</span></p>
              <p className="text-xs text-muted-foreground mt-1">{Number(cat.partsMarkup)}% parts markup · {Number(cat.minimumMarginPct)}% minimum margin · {cat.customerCount} customers</p>
            </CardContent>
          </Card>
        ))}
        {data.length === 0 && !isLoading && (
          <div className="col-span-4 text-center py-8 text-muted-foreground">
            No categories yet. Create one to start applying custom pricing.
          </div>
        )}
      </div>

      {/* Table */}
      <Card className="shadow-sm border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold">All Categories</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Labor Rate</TableHead>
                <TableHead>Parts Markup</TableHead>
                <TableHead>Minimum Margin</TableHead>
                <TableHead>Customers</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
              ) : data.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No categories found.</TableCell></TableRow>
              ) : data.map(cat => (
                <TableRow key={cat.id} className="hover:bg-muted/50">
                  <TableCell className="font-medium">{cat.name}</TableCell>
                  <TableCell className="text-muted-foreground text-sm">{cat.description || "—"}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="font-mono">${Number(cat.laborRate).toFixed(2)}/hr</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{Number(cat.partsMarkup)}%</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{Number(cat.minimumMarginPct)}%</Badge>
                  </TableCell>
                  <TableCell>{cat.customerCount}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setPricingCategory(cat)}>Pricing rules</Button>
                      <Button size="sm" variant="ghost" onClick={() => openEdit(cat)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm" variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => confirm(`Delete "${cat.name}"?`) && remove.mutate(cat.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Create / Edit dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Category" : "New Category"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4 mt-2">
            <div className="space-y-2">
              <Label>Category Name *</Label>
              <Input
                required
                placeholder="e.g. Fleet, VIP, Retail"
                value={form.name}
                onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                placeholder="Optional description..."
                value={form.description}
                onChange={e => setForm(p => ({ ...p, description: e.target.value }))}
                rows={2}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Labor Rate ($/hr)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.laborRate}
                  onChange={e => setForm(p => ({ ...p, laborRate: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label>Parts Markup (%)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.partsMarkup}
                  onChange={e => setForm(p => ({ ...p, partsMarkup: e.target.value }))}
                />
              </div>
                <div className="space-y-2 col-span-2">
                  <Label>Minimum Estimate Margin (%)</Label>
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    required
                    value={form.minimumMarginPct}
                    onChange={e => setForm(p => ({ ...p, minimumMarginPct: e.target.value }))}
                  />
                </div>
            </div>
            <p className="text-xs text-muted-foreground">
              These are fallback prices when no effective-dated rule matches. The minimum margin is a warning threshold for draft estimates.
            </p>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={closeDialog}>Cancel</Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving..." : editing ? "Save Changes" : "Create Category"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!pricingCategory} onOpenChange={(value) => !value && setPricingCategory(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{pricingCategory?.name} pricing rules</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Rule dates use an inclusive start and exclusive end. Part cost bands include the minimum and exclude the maximum. Overlapping rules are rejected.
          </p>
          {rulesLoading ? <p className="py-4 text-sm text-muted-foreground">Loading pricing rules…</p> : (
            <div className="space-y-6">
              <section className="space-y-3">
                <h3 className="font-semibold">Parts cost bands</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <Input aria-label="Minimum cost inclusive" type="number" min="0" step="0.01" value={partForm.minCost} onChange={e => setPartForm(f => ({ ...f, minCost: e.target.value }))} placeholder="Min cost" />
                  <Input aria-label="Maximum cost exclusive" type="number" min="0" step="0.01" value={partForm.maxCostExclusive} onChange={e => setPartForm(f => ({ ...f, maxCostExclusive: e.target.value }))} placeholder="Max cost (optional)" />
                  <Input aria-label="Parts markup percent" type="number" min="0" step="0.01" value={partForm.markupPct} onChange={e => setPartForm(f => ({ ...f, markupPct: e.target.value }))} placeholder="Markup %" />
                  <Input aria-label="Rule minimum margin percent" type="number" min="0" max="100" step="0.01" value={partForm.minimumMarginPct} onChange={e => setPartForm(f => ({ ...f, minimumMarginPct: e.target.value }))} placeholder="Minimum margin %" />
                  <Input aria-label="Parts rule effective from" type="date" value={partForm.effectiveFrom} onChange={e => setPartForm(f => ({ ...f, effectiveFrom: e.target.value }))} />
                  <Input aria-label="Parts rule effective to" type="date" value={partForm.effectiveTo} onChange={e => setPartForm(f => ({ ...f, effectiveTo: e.target.value }))} />
                </div>
                <Button type="button" disabled={!can("customer_categories", "edit") || addPartRule.isPending} onClick={() => addPartRule.mutate()}>
                  Add parts band
                </Button>
                {addPartRule.isError && <p role="alert" className="text-sm text-destructive">{addPartRule.error.message}</p>}
                <div className="space-y-2">
                  {(rules?.parts ?? []).map((rule) => (
                    <div key={rule.id} className="flex items-center justify-between gap-3 rounded border p-2 text-sm">
                      <span>${Number(rule.minCost).toFixed(2)}–{rule.maxCostExclusive == null ? "∞" : `$${Number(rule.maxCostExclusive).toFixed(2)} exclusive`} · {Number(rule.markupPct)}% markup · {Number(rule.minimumMarginPct)}% min margin · {rule.effectiveFrom} to {rule.effectiveTo ?? "open"}</span>
                      {can("customer_categories", "edit") && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => deleteRule.mutate({ kind: "parts", id: rule.id })}>Remove</Button>}
                    </div>
                  ))}
                  {!rules?.parts?.length && <p className="text-sm text-muted-foreground">No cost bands; the category fallback markup applies.</p>}
                </div>
              </section>
              <section className="space-y-3 border-t pt-5">
                <h3 className="font-semibold">Labor rates</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Input aria-label="Labor hourly rate" type="number" min="0" step="0.01" value={laborForm.hourlyRate} onChange={e => setLaborForm(f => ({ ...f, hourlyRate: e.target.value }))} placeholder="Rate / hour" />
                  <Input aria-label="Labor minimum margin percent" type="number" min="0" max="100" step="0.01" value={laborForm.minimumMarginPct} onChange={e => setLaborForm(f => ({ ...f, minimumMarginPct: e.target.value }))} placeholder="Minimum margin %" />
                  <Input aria-label="Labor effective from" type="date" value={laborForm.effectiveFrom} onChange={e => setLaborForm(f => ({ ...f, effectiveFrom: e.target.value }))} />
                  <Input aria-label="Labor effective to" type="date" value={laborForm.effectiveTo} onChange={e => setLaborForm(f => ({ ...f, effectiveTo: e.target.value }))} />
                </div>
                <Button type="button" disabled={!can("customer_categories", "edit") || addLaborRule.isPending} onClick={() => addLaborRule.mutate()}>
                  Add labor rate
                </Button>
                {addLaborRule.isError && <p role="alert" className="text-sm text-destructive">{addLaborRule.error.message}</p>}
                <div className="space-y-2">
                  {(rules?.labor ?? []).map((rule) => (
                    <div key={rule.id} className="flex items-center justify-between gap-3 rounded border p-2 text-sm">
                      <span>${Number(rule.hourlyRate).toFixed(2)}/hr · {Number(rule.minimumMarginPct)}% min margin · {rule.effectiveFrom} to {rule.effectiveTo ?? "open"}</span>
                      {can("customer_categories", "edit") && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => deleteRule.mutate({ kind: "labor", id: rule.id })}>Remove</Button>}
                    </div>
                  ))}
                  {!rules?.labor?.length && <p className="text-sm text-muted-foreground">No dated labor rates; the category fallback applies.</p>}
                </div>
              </section>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPricingCategory(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
