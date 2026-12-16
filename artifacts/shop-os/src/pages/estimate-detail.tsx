import { useRef, useState, useEffect } from "react";
import { useRoute, useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useGetEstimate, getGetEstimateQueryKey,
  useSendEstimateRevision, useResendEstimateRevision,
  useReplaceEstimateRevisionDraftItems,
  useGetInventory,
  getGetInventoryQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, Printer, Send, Copy, Plus, Trash2, Save, X, Search, Package, Wrench, Bot, BookOpen } from "lucide-react";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { CannedJobPicker, type CannedJob } from "@/components/canned-job-picker";
import { AIEstimateModal } from "@/components/ai-estimate-modal";
import { RepairGuideModal } from "@/components/repair-guide-modal";
import { useShopSettings } from "@/hooks/use-shop-settings";
import { useAuth } from "@/hooks/useAuth";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

export default function EstimateDetail() {
  const [match, params] = useRoute("/estimates/:id");
  const id = match ? parseInt(params.id) : 0;
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const printRef = useRef<HTMLDivElement>(null);
  const { user, can } = useAuth();
  const canManageDiscountCodes = !!user?.roles?.some((role) => role === "admin" || role === "manager");
  const isPricingManager = canManageDiscountCodes;

  const [isEditing, setIsEditing] = useState(false);
  const [draftItems, setDraftItems] = useState<any[]>([]);
  const [cannedJobOpen, setCannedJobOpen] = useState(false);
  const [aiEstimateOpen, setAiEstimateOpen] = useState(false);
  const [repairGuideOpen, setRepairGuideOpen] = useState(false);
  const [activePartIndex, setActivePartIndex] = useState<number | null>(null);
  const [partSearch, setPartSearch] = useState("");
  const [debouncedPartSearch, setDebouncedPartSearch] = useState("");
  const [showAllInventory, setShowAllInventory] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [applyingPricing, setApplyingPricing] = useState(false);

  const { data: estimate, isLoading } = useGetEstimate(id, {
    query: { enabled: !!id, queryKey: getGetEstimateQueryKey(id) },
  });
  const pricingReviewQuery = useQuery({
    queryKey: ["estimate-pricing-review", id],
    enabled: !!id,
    queryFn: async () => {
      const response = await fetch(`/api/repair-orders/revisions/${id}/pricing-review`);
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
  });
  const getDiscountPolicy = (code: string) =>
    (estimate?.discountCodePolicies ?? []).find(
      (policy: any) => policy.code.toUpperCase() === code.trim().toUpperCase(),
    );
  const toDraftItem = (item: any) => {
    const policy = item.kind === "discount" ? getDiscountPolicy(item.discountCode ?? "") : undefined;
    return {
      kind: item.kind,
      description: item.description,
      discountCode: item.discountCode ?? "",
      discountExpiresOn: policy?.expiresOn ?? "",
      discountRedemptionLimit: policy?.redemptionLimit == null ? "" : String(policy.redemptionLimit),
      quantity: item.kind === "labor" ? Number(item.estimatedHours ?? item.quantity) : Number(item.quantity),
      unitPrice: Number(item.unitPrice),
      unitCost: item.unitCost == null ? null : Number(item.unitCost),
      inventoryItemId: item.inventoryItemId ?? null,
      priceIncludesTax: item.kind === "part" && item.priceIncludesTax === true,
      warrantyMonths: item.warrantyMonths ?? null,
      warrantyMiles: item.warrantyMiles ?? null,
    };
  };
  const { data: shop } = useShopSettings();
  const vehicleSnapshot = estimate?.vehicleSnapshot as any;
  const vehicleFitmentParams = !showAllInventory && vehicleSnapshot?.year && vehicleSnapshot?.make && vehicleSnapshot?.model
    ? {
        vehicleYear: Number(vehicleSnapshot.year),
        vehicleMake: String(vehicleSnapshot.make),
        vehicleModel: String(vehicleSnapshot.model),
      }
    : {};

  const sendEstimate = useSendEstimateRevision();
  const resendEstimate = useResendEstimateRevision();
  const saveDraftItems = useReplaceEstimateRevisionDraftItems();
  const inventoryQuery = useGetInventory(
    { search: debouncedPartSearch || undefined, limit: 20, ...vehicleFitmentParams },
    {
      query: {
        enabled: isEditing && activePartIndex !== null && debouncedPartSearch.length > 0,
        queryKey: getGetInventoryQueryKey({
          search: debouncedPartSearch || undefined,
          limit: 20,
          ...vehicleFitmentParams,
        }),
      },
    },
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedPartSearch(partSearch.trim()), 200);
    return () => clearTimeout(timer);
  }, [partSearch]);

  useEffect(() => {
    if (estimate && isEditing) {
      if (draftItems.length === 0 && estimate.items.length > 0) {
        setDraftItems(estimate.items.map(toDraftItem));
      }
    }
  }, [estimate, isEditing]);

  const status = estimate?.status;
  const publicToken = estimate?.publicToken;
  const publicUrl = publicToken ? `${window.location.origin}/estimate/${publicToken}` : null;
  const isDraft = status === "draft";
  const repairGuideVehicle = {
    year: Number(vehicleSnapshot?.year ?? 0),
    make: String(vehicleSnapshot?.make ?? ""),
    model: String(vehicleSnapshot?.model ?? ""),
  };
  const repairGuideRepair = (isEditing ? draftItems : estimate?.items ?? [])
    .map((item: any) => item.description)
    .filter(Boolean)
    .join(", ");

  const sendWithReason = (reason?: string) => {
    sendEstimate.mutate({ revisionId: id, data: reason ? { marginOverrideReason: reason } : {} } as any, {
      onSuccess: (result: any) => {
        setOverrideOpen(false);
        setOverrideReason("");
        if (result.emailSent) {
          toast({ title: "Estimate sent", description: "The estimate email was delivered to the customer." });
        } else {
          toast({
            title: "Estimate sent, but email was not delivered",
            description: result.emailError || "Use the approval link to share it with the customer.",
            variant: "destructive",
          });
        }
        queryClient.invalidateQueries({ queryKey: getGetEstimateQueryKey(id) });
        queryClient.invalidateQueries({ queryKey: ["estimate-pricing-review", id] });
      },
      onError: (err: any) => {
        toast({ title: "Failed to send estimate", description: err.message, variant: "destructive" });
      }
    });
  };
  const handleSend = () => {
    if (pricingReviewQuery.data?.belowMinimum && isPricingManager) {
      setOverrideOpen(true);
      return;
    }
    sendWithReason();
  };

  const handleApplyPricing = async () => {
    setApplyingPricing(true);
    try {
      const response = await fetch(`/api/repair-orders/revisions/${id}/pricing-apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(await response.text());
      const result = await response.json();
      setDraftItems((result.items ?? []).map(toDraftItem));
      queryClient.invalidateQueries({ queryKey: getGetEstimateQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: ["estimate-pricing-review", id] });
      toast({ title: "Category pricing applied", description: "Review the prices and estimated costs before sending." });
    } catch (error) {
      toast({
        title: "Could not apply category pricing",
        description: error instanceof Error ? error.message : "Pricing could not be applied.",
        variant: "destructive",
      });
    } finally {
      setApplyingPricing(false);
    }
  };

  const handleResend = () => {
    resendEstimate.mutate({ revisionId: id }, {
      onSuccess: (result: any) => {
        if (result.emailSent) {
          toast({ title: "Estimate resent", description: "The estimate email was sent again to the customer." });
        } else {
          toast({
            title: "Estimate remains pending, but email was not delivered",
            description: result.emailError || "Use the approval link to share it with the customer.",
            variant: "destructive",
          });
        }
        queryClient.invalidateQueries({ queryKey: getGetEstimateQueryKey(id) });
      },
      onError: (err: any) => {
        toast({ title: "Failed to resend estimate", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleCopyLink = () => {
    if (!publicUrl) return;
    navigator.clipboard.writeText(publicUrl).then(
      () => toast({ title: "Link copied" }),
      () => toast({ title: "Could not copy", variant: "destructive" }),
    );
  };

  const handleSaveDraft = () => {
    const payload = draftItems.map((item, idx) => ({
      position: idx + 1,
      kind: item.kind,
      description: item.description,
      ...(item.kind === "discount" ? { discountCode: item.discountCode?.trim() || null } : {}),
      ...(canManageDiscountCodes && item.kind === "discount" && item.discountCode?.trim() ? {
        discountExpiresOn: item.discountExpiresOn || null,
        discountRedemptionLimit: item.discountRedemptionLimit === "" || item.discountRedemptionLimit == null
          ? null
          : Number(item.discountRedemptionLimit),
      } : {}),
      quantity: String(item.quantity),
      unitPrice: String(item.unitPrice),
      ...(item.kind === "part" ? { priceIncludesTax: item.priceIncludesTax === true } : {}),
      ...(item.kind !== "discount" ? {
        unitCost: item.unitCost == null || item.unitCost === "" ? null : String(item.unitCost),
        warrantyMonths: item.warrantyMonths ?? null,
        warrantyMiles: item.warrantyMiles ?? null,
      } : {}),
      ...(item.kind === "part" ? {
        inventoryItemId: item.inventoryItemId ?? null,
      } : {}),
      ...(item.kind === "labor" ? { estimatedHours: String(item.quantity) } : {}),
    }));

    saveDraftItems.mutate({ revisionId: id, data: { items: payload } }, {
      onSuccess: () => {
        toast({ title: "Draft saved" });
        queryClient.invalidateQueries({ queryKey: getGetEstimateQueryKey(id) });
        queryClient.invalidateQueries({ queryKey: ["estimate-pricing-review", id] });
        setIsEditing(false);
      },
      onError: (err: any) => toast({ title: "Failed to save draft", description: err.message, variant: "destructive" }),
    });
  };

  const addDraftItem = () => {
    setDraftItems([...draftItems, { kind: "labor", description: "", quantity: 1, unitPrice: 0, priceIncludesTax: false }]);
  };
  const removeDraftItem = (index: number) => {
    setDraftItems(draftItems.filter((_, i) => i !== index));
  };
  const updateDraftItem = (index: number, field: string, value: any) => {
    const newItems = [...draftItems];
    newItems[index] = { ...newItems[index], [field]: value };
    if (field === "discountCode") {
      const policy = getDiscountPolicy(value);
      newItems[index].discountExpiresOn = policy?.expiresOn ?? "";
      newItems[index].discountRedemptionLimit = policy?.redemptionLimit == null ? "" : String(policy.redemptionLimit);
    }
    setDraftItems(newItems);
  };

  const selectInventoryPart = (index: number, item: any) => {
    const newItems = [...draftItems];
    newItems[index] = {
      ...newItems[index],
      kind: "part",
      description: item.name,
      unitPrice: Number(item.sellPrice ?? 0),
       unitCost: Number(item.costPrice ?? 0),
      partNumber: item.partNumber ?? "",
       inventoryItemId: item.id,
    };
    setDraftItems(newItems);
    setPartSearch(item.name);
    setActivePartIndex(null);
    setDebouncedPartSearch("");
  };

  const addCannedJob = (job: CannedJob) => {
    const items = job.items.map((item) => ({
      kind: item.type,
      description: item.description,
      quantity: item.type === "labor" ? Number(item.quantity || job.estimatedHours || 1) : Number(item.quantity || 1),
      unitPrice: Number(item.unitPrice || 0),
      priceIncludesTax: false,
    }));
    setDraftItems((current) => [...current, ...items]);
  };
  const openCannedJobs = () => {
    setDraftItems((estimate?.items ?? []).map(toDraftItem));
    setIsEditing(true);
    setCannedJobOpen(true);
  };

  const addAIEstimate = (items: Array<{
    type: "labor" | "part" | "fee" | "discount";
    description: string;
    quantity: number;
    unitPrice: number;
  }>) => {
    setDraftItems((current) => [
      ...current,
      ...items.map((item) => ({
        kind: item.type,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        priceIncludesTax: false,
      })),
    ]);
  };

  const formatCurrency = (val: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(val);

  const handlePrint = () => {
    const el = printRef.current;
    if (!el) return;
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(`
      <html>
        <head>
          <title>Estimate Revision ${estimate?.revisionNo}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 24px; color: #111; }
            h1 { font-size: 20px; margin-bottom: 4px; }
            .meta { color: #555; font-size: 13px; margin-bottom: 20px; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; }
            th { background: #f0f0f0; text-align: left; padding: 6px 8px; font-size: 12px; }
            td { padding: 6px 8px; border-bottom: 1px solid #eee; }
            .totals { margin-top: 16px; float: right; width: 240px; font-size: 13px; }
            .totals div { display: flex; justify-content: space-between; padding: 3px 0; }
            .totals .grand { font-weight: bold; font-size: 15px; border-top: 2px solid #ddd; margin-top: 4px; padding-top: 6px; }
            @media print { body { padding: 0; } }
          </style>
        </head>
        <body>${el.innerHTML}</body>
      </html>
    `);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 300);
  };

  if (isLoading) return <div className="p-8"><Skeleton className="h-64 w-full" /></div>;
  if (!estimate) return <div className="p-8 text-center">Estimate not found</div>;

  const shopAddress = [
    shop?.addressLine1,
    shop?.addressLine2,
    [shop?.city, shop?.state, shop?.postalCode].filter(Boolean).join(", "),
  ].filter(Boolean);
  const shopContact = [shop?.phone, shop?.email, shop?.website].filter(Boolean);

  return (
    <div className="p-8 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => setLocation(`/repair-orders/${estimate.repairOrderId}`)}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div>
            <h1 className="text-3xl font-bold tracking-tight capitalize">
              {estimate.kind} #{estimate.revisionNo}
            </h1>
            <Badge variant="outline" className="mt-1 capitalize">
              {status?.replace("_", " ")}
            </Badge>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button variant="outline" onClick={handlePrint}>
            <Printer className="h-4 w-4 mr-2" /> Print
          </Button>
          <Button
            variant="outline"
            onClick={() => setRepairGuideOpen(true)}
            disabled={!repairGuideVehicle.year || !repairGuideVehicle.make || !repairGuideVehicle.model}
            title="Open repair steps and YouTube videos"
          >
            <BookOpen className="h-4 w-4 mr-2" /> How To & Videos
          </Button>
          {status === "draft" && (
            <Button
              onClick={handleSend}
              disabled={sendEstimate.isPending || (pricingReviewQuery.data?.belowMinimum && !isPricingManager)}
              className="bg-blue-600 hover:bg-blue-700 text-white"
            >
              <Send className="h-4 w-4 mr-2" /> {sendEstimate.isPending ? "Sending…" : "Send for approval"}
            </Button>
          )}
          {status === "sent" && (
            <Button onClick={handleResend} disabled={resendEstimate.isPending} className="bg-blue-600 hover:bg-blue-700 text-white">
              <Send className="h-4 w-4 mr-2" /> {resendEstimate.isPending ? "Resending…" : "Resend email"}
            </Button>
          )}
        </div>
      </div>

      {publicUrl && (
        <Card className="border-dashed">
          <CardContent className="py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="text-sm">
              <p className="text-xs uppercase tracking-wide text-muted-foreground mb-0.5">Customer approval link</p>
              <a href={publicUrl} target="_blank" rel="noreferrer" className="text-primary underline break-all">{publicUrl}</a>
            </div>
            <Button size="sm" variant="outline" onClick={handleCopyLink}>
              <Copy className="h-3.5 w-3.5 mr-1" /> Copy
            </Button>
          </CardContent>
        </Card>
      )}

      <Card className="shadow-sm border-border">
        <CardContent className="p-8">
          <div className="flex justify-between items-start mb-8">
            <div>
              <h2 className="text-lg font-bold mb-2">{shop?.shopName || "915motors"}</h2>
              {shopAddress.length > 0 && <p className="text-sm text-muted-foreground">{shopAddress.map((line, index) => <span key={index}>{index > 0 && <br />}{line}</span>)}</p>}
              {shopContact.length > 0 && <p className="text-xs text-muted-foreground mt-2">{shopContact.join(" • ")}</p>}
              {shop?.ein && <p className="text-xs text-muted-foreground mt-1">Tax ID: {shop.ein}</p>}
              {shop?.additionalInfo && <p className="text-xs text-muted-foreground mt-1 whitespace-pre-line">{shop.additionalInfo}</p>}
            </div>
            <div className="text-right">
              <h3 className="font-semibold text-lg mb-2">Estimate For</h3>
              <p className="text-sm">{(estimate.customerSnapshot as any)?.firstName} {(estimate.customerSnapshot as any)?.lastName}</p>
              {(estimate.vehicleSnapshot as any) && (
                <p className="text-sm text-muted-foreground">
                  {(estimate.vehicleSnapshot as any).year} {(estimate.vehicleSnapshot as any).make} {(estimate.vehicleSnapshot as any).model}
                </p>
              )}
            </div>
          </div>

          <Separator className="my-6" />

          {isEditing ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">Edit Draft Items</h3>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAiEstimateOpen(true)}>
                    <Bot className="h-4 w-4 mr-2" /> AI Estimate
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setCannedJobOpen(true)}>
                    <Wrench className="h-4 w-4 mr-2" /> Canned Jobs
                  </Button>
                  <Button variant="outline" size="sm" onClick={addDraftItem}>
                    <Plus className="h-4 w-4 mr-2" /> Add Item
                  </Button>
                </div>
              </div>
              <div className="space-y-3">
                {draftItems.map((item, idx) => {
                  const code = item.discountCode?.trim().toUpperCase() ?? "";
                  const policy = code ? getDiscountPolicy(code) : undefined;
                  const expiresOn = canManageDiscountCodes ? item.discountExpiresOn || null : policy?.expiresOn ?? null;
                  const limitValue = canManageDiscountCodes ? item.discountRedemptionLimit : policy?.redemptionLimit;
                  const limit = limitValue === "" || limitValue == null ? null : Number(limitValue);
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const expired = !!expiresOn && new Date(`${expiresOn}T00:00:00`) < today;
                  const redeemedCount = Number(policy?.redeemedCount ?? 0);
                  const reservedCount = Number(policy?.reservedCount ?? 0);
                  const exhausted = limit != null && redeemedCount + reservedCount >= limit;
                  return (
                  <div key={idx} className="grid grid-cols-1 items-end gap-3 rounded-md border p-3 sm:grid-cols-[120px_minmax(0,1fr)_80px_100px_100px_auto]">
                    <div className="space-y-1.5">
                      <Label htmlFor={`draft-kind-${idx}`} className="text-xs">Type</Label>
                      <Select value={item.kind} onValueChange={(v) => updateDraftItem(idx, 'kind', v)}>
                        <SelectTrigger id={`draft-kind-${idx}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="labor">Labor</SelectItem>
                          <SelectItem value="part">Part</SelectItem>
                          <SelectItem value="fee">Fee</SelectItem>
                          <SelectItem value="discount">Discount</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`draft-description-${idx}`} className="text-xs">Description</Label>
                      <Input
                        id={`draft-description-${idx}`}
                        placeholder="Describe the work or part"
                        value={item.description}
                        onChange={(e) => updateDraftItem(idx, 'description', e.target.value)}
                      />
                      {item.kind === "discount" && (
                        <div className="space-y-1.5 pt-1">
                          <Label htmlFor={`draft-discount-code-${idx}`} className="text-xs">Discount code (optional)</Label>
                          <Input
                            id={`draft-discount-code-${idx}`}
                            data-testid={`input-discount-code-${idx}`}
                            placeholder="e.g. FIRSTVISIT"
                            maxLength={64}
                            value={item.discountCode ?? ""}
                            onChange={(e) => updateDraftItem(idx, "discountCode", e.target.value.toUpperCase())}
                          />
                          {item.discountCode?.trim() && (estimate?.usedDiscountCodes ?? []).some(
                            (code: string) => code.toUpperCase() === item.discountCode.trim().toUpperCase(),
                          ) && (
                            <div role="status" data-testid={`status-duplicate-discount-code-${idx}`} className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                              This customer has used this discount code on a previous invoice. Confirm it is eligible before applying it again.
                            </div>
                          )}
                          {(expired || exhausted) && (
                            <div role="alert" data-testid={`status-invalid-discount-code-${idx}`} className="rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                              {expired && exhausted
                                ? `This discount code expired on ${expiresOn} and has reached its redemption limit. It cannot be applied.`
                                : expired
                                  ? `This discount code expired on ${expiresOn}. It cannot be applied.`
                                  : `This discount code has reached its redemption limit (${redeemedCount} redeemed${reservedCount ? `, ${reservedCount} reserved` : ""} of ${limit}). It cannot be applied.`}
                            </div>
                          )}
                          {policy && !expired && !exhausted && (expiresOn || limit != null) && (
                            <div role="status" data-testid={`status-discount-code-availability-${idx}`} className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
                              {expiresOn ? `Valid through ${expiresOn}. ` : ""}
                              {limit != null ? `${redeemedCount} redeemed${reservedCount ? `, ${reservedCount} reserved` : ""} of ${limit} redemptions.` : ""}
                            </div>
                          )}
                          {canManageDiscountCodes && (
                            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                              <div className="space-y-1">
                                <Label htmlFor={`draft-discount-expires-${idx}`} className="text-xs">Expiry date (optional)</Label>
                                <Input
                                  id={`draft-discount-expires-${idx}`}
                                  data-testid={`input-discount-expiry-${idx}`}
                                  type="date"
                                  disabled={!item.discountCode?.trim()}
                                  value={item.discountExpiresOn ?? ""}
                                  onChange={(e) => updateDraftItem(idx, "discountExpiresOn", e.target.value)}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label htmlFor={`draft-discount-limit-${idx}`} className="text-xs">Total redemptions (optional)</Label>
                                <Input
                                  id={`draft-discount-limit-${idx}`}
                                  data-testid={`input-discount-redemption-limit-${idx}`}
                                  type="number"
                                  min="1"
                                  step="1"
                                  placeholder={item.discountCode?.trim() ? "Unlimited" : "Enter code first"}
                                  disabled={!item.discountCode?.trim()}
                                  value={item.discountRedemptionLimit ?? ""}
                                  onChange={(e) => updateDraftItem(idx, "discountRedemptionLimit", e.target.value)}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      {item.kind === "part" && (
                        <div className="relative">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                              className="h-8 pl-7 text-xs"
                              placeholder="Search compatible parts by name, part #, or category"
                              value={activePartIndex === idx ? partSearch : ""}
                              onFocus={() => {
                                setActivePartIndex(idx);
                                setPartSearch(item.description || "");
                              }}
                              onChange={(e) => {
                                setActivePartIndex(idx);
                                setPartSearch(e.target.value);
                              }}
                            />
                          </div>
                          {vehicleSnapshot?.year && vehicleSnapshot?.make && vehicleSnapshot?.model && (
                            <button
                              type="button"
                              className="mt-1 text-xs text-muted-foreground underline-offset-2 hover:underline"
                              onClick={() => setShowAllInventory((value) => !value)}
                            >
                              {showAllInventory
                                ? "Showing all inventory · show vehicle-compatible parts"
                                : `Showing parts for ${vehicleSnapshot.year} ${vehicleSnapshot.make} ${vehicleSnapshot.model} · show all inventory`}
                            </button>
                          )}
                          {activePartIndex === idx && debouncedPartSearch && (
                            <div className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border bg-popover p-1 shadow-md">
                              {inventoryQuery.isLoading ? (
                                <div className="p-2 text-xs text-muted-foreground">Searching inventory…</div>
                              ) : inventoryQuery.isError ? (
                                <div className="p-2 text-xs text-destructive">Inventory search failed. Manual entry is still available.</div>
                              ) : inventoryQuery.data?.data?.length ? (
                                inventoryQuery.data.data.map((result: any) => (
                                  <button
                                    type="button"
                                    key={result.id}
                                    className="flex w-full items-start gap-2 rounded-sm p-2 text-left text-xs hover:bg-muted"
                                    onMouseDown={(event) => {
                                      event.preventDefault();
                                      selectInventoryPart(idx, result);
                                    }}
                                  >
                                    <Package className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                    <span className="min-w-0 flex-1">
                                      <span className="block truncate font-medium">{result.name}</span>
                                      <span className="block truncate text-muted-foreground">
                                        {result.partNumber || "No part number"}{result.category ? ` · ${result.category}` : ""}
                                        {" · "}{Number(result.quantity ?? 0)} in stock
                                      </span>
                                    </span>
                                    <span className="font-medium">${Number(result.sellPrice ?? 0).toFixed(2)}</span>
                                  </button>
                                ))
                              ) : (
                                <div className="p-2 text-xs text-muted-foreground">No inventory matches. You can enter the part manually.</div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    {item.kind === "part" && (
                      <label className="flex items-center gap-2 text-xs sm:col-span-2">
                        <input
                          type="checkbox"
                          checked={item.priceIncludesTax === true}
                          onChange={(e) => updateDraftItem(idx, "priceIncludesTax", e.target.checked)}
                        />
                        Price includes tax
                      </label>
                    )}
                    <div className="space-y-1.5">
                      <Label htmlFor={`draft-quantity-${idx}`} className="text-xs">
                        {item.kind === "labor" ? "Hours" : "Quantity"}
                      </Label>
                      <Input
                        id={`draft-quantity-${idx}`}
                        type="number"
                        min="0"
                        step="0.001"
                        placeholder={item.kind === "labor" ? "e.g. 1.5" : "e.g. 2"}
                        value={item.quantity}
                        onChange={(e) => updateDraftItem(idx, 'quantity', e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`draft-unit-price-${idx}`} className="text-xs">
                        {item.kind === "labor" ? "Hourly Rate" : "Unit Price"}
                      </Label>
                      <Input
                        id={`draft-unit-price-${idx}`}
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder={item.kind === "labor" ? "e.g. 125.00" : "e.g. 49.99"}
                        value={item.unitPrice}
                        onChange={(e) => updateDraftItem(idx, 'unitPrice', e.target.value)}
                      />
                    </div>
                    {item.kind !== "discount" && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`draft-unit-cost-${idx}`} className="text-xs">
                          {item.kind === "labor" ? "Cost / Hour" : "Unit Cost"}
                        </Label>
                        <Input
                          id={`draft-unit-cost-${idx}`}
                          data-testid={`input-estimate-unit-cost-${idx}`}
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Unknown"
                          value={item.unitCost ?? ""}
                          onChange={(e) => updateDraftItem(idx, "unitCost", e.target.value === "" ? null : e.target.value)}
                        />
                      </div>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      data-testid={`button-remove-estimate-item-${idx}`}
                      onClick={() => removeDraftItem(idx)}
                      className="text-destructive"
                      aria-label={`Remove item ${idx + 1}`}
                      title={`Remove item ${idx + 1}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2 pt-4 border-t">
                <Button variant="outline" onClick={() => setIsEditing(false)}>Cancel</Button>
                <Button onClick={handleSaveDraft} disabled={saveDraftItems.isPending}>
                  <Save className="h-4 w-4 mr-2" /> Save Draft
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-semibold">Items</h3>
                {isDraft && (
                  <div className="flex gap-2">
                    {can("estimates", "edit") && (
                      <Button variant="outline" size="sm" onClick={openCannedJobs}>
                        <Wrench className="h-4 w-4 mr-2" /> Add Canned Job
                      </Button>
                    )}
                    {can("estimates", "edit") && (
                      <Button variant="outline" size="sm" onClick={handleApplyPricing} disabled={applyingPricing}>
                        {applyingPricing ? "Applying…" : "Apply category pricing"}
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => {
                      setDraftItems(estimate.items.map(toDraftItem));
                      if (estimate.items.length === 0) {
                        setDraftItems([{ kind: "labor", description: "", quantity: 1, unitPrice: 0, priceIncludesTax: false }]);
                      }
                      setIsEditing(true);
                    }}>
                      Edit Items
                    </Button>
                  </div>
                )}
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Description</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Quantity / Hours</TableHead>
                    <TableHead className="text-right">Unit Price / Hourly Rate</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {estimate.items?.map((item: any) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">{item.description}</TableCell>
                      <TableCell className="capitalize">{item.kind}</TableCell>
                      <TableCell className="text-right">
                        {item.kind === "labor" ? (item.estimatedHours ?? item.quantity) : item.quantity}
                      </TableCell>
                      <TableCell className="text-right">{formatCurrency(Number(item.unitPrice))}</TableCell>
                      <TableCell className="text-right font-medium">
                        {formatCurrency(Number(item.quantity) * Number(item.unitPrice))}
                      </TableCell>
                    </TableRow>
                  ))}
                  {(!estimate.items || estimate.items.length === 0) && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-6 text-muted-foreground text-sm">
                        No items added to this draft yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </>
          )}
          <CannedJobPicker
            open={cannedJobOpen}
            onClose={() => setCannedJobOpen(false)}
            onPick={addCannedJob}
          />
          <AIEstimateModal
            open={aiEstimateOpen}
            onClose={() => setAiEstimateOpen(false)}
            vehicles={(() => {
              const vehicle = estimate?.vehicleSnapshot as any;
              return vehicle?.id
                ? [{
                    id: Number(vehicle.id),
                    year: Number(vehicle.year),
                    make: String(vehicle.make ?? ""),
                    model: String(vehicle.model ?? ""),
                  }]
                : [];
            })()}
            selectedVehicleId={Number((estimate?.vehicleSnapshot as any)?.id ?? 0)}
            onApply={addAIEstimate}
          />
          <RepairGuideModal
            open={repairGuideOpen}
            onClose={() => setRepairGuideOpen(false)}
            vehicle={repairGuideVehicle}
            initialRepair={repairGuideRepair}
          />

          <div className="mt-8 flex justify-end">
            <div className="w-64 space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span>{formatCurrency(Number(estimate.subtotal))}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Tax</span>
                <span>{formatCurrency(Number(estimate.taxAmount))}</span>
              </div>
              <Separator />
              <div className="flex justify-between font-bold text-lg">
                <span>Total</span>
                <span>{formatCurrency(Number(estimate.total))}</span>
              </div>
            </div>
          </div>
          {!isEditing && (
            <div className="mt-6 rounded-lg border p-4" data-testid="estimate-pricing-review">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold">Projected estimate margin</h3>
                  <p className="text-xs text-muted-foreground">Pre-tax estimate. Embedded tax is removed from tax-inclusive part prices.</p>
                </div>
                {pricingReviewQuery.isLoading && <span className="text-sm text-muted-foreground">Calculating…</span>}
              </div>
              {pricingReviewQuery.isError && (
                <p role="alert" className="mt-3 text-sm text-destructive">Could not load the pricing review. Sending is still checked by the server.</p>
              )}
              {pricingReviewQuery.data?.historicalSnapshotAvailable === false && (
                <p className="mt-3 text-sm text-muted-foreground">{pricingReviewQuery.data.message}</p>
              )}
              {pricingReviewQuery.data?.projectedMarginPct != null && (
                <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
                  <p className={`text-2xl font-bold ${pricingReviewQuery.data.belowMinimum ? "text-destructive" : "text-foreground"}`}>
                    {Number(pricingReviewQuery.data.projectedMarginPct).toFixed(1)}%
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Gross profit {formatCurrency(Number(pricingReviewQuery.data.projectedGrossProfit))} · minimum {Number(pricingReviewQuery.data.minimumMarginPct).toFixed(1)}%
                  </p>
                </div>
              )}
              {pricingReviewQuery.data?.marginComplete === false && (
                <p className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  Margin is incomplete. Estimated cost is missing for {pricingReviewQuery.data.missingCosts?.length ?? 0} line(s); shown costs do not include those items.
                </p>
              )}
              {!!pricingReviewQuery.data?.missingCosts?.length && (
                <ul className="mt-2 list-inside list-disc text-xs text-amber-900">
                  {pricingReviewQuery.data.missingCosts.map((line: any) => (
                    <li key={`${line.position}-${line.description}`}>{line.description} ({line.kind}) — add its unit cost before relying on the margin.</li>
                  ))}
                </ul>
              )}
              {pricingReviewQuery.data?.belowMinimum && (
                <p role="alert" className="mt-3 rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                  This estimate is below the configured minimum. {isPricingManager
                    ? "A manager override reason is required to send it."
                    : "Only a manager can send it with an override reason."}
                </p>
              )}
              {estimate.marginOverrideReason && (
                <p className="mt-3 rounded border px-3 py-2 text-sm">
                  Manager override recorded: “{estimate.marginOverrideReason}”
                </p>
              )}
              {isDraft && pricingReviewQuery.data?.lines?.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Line</TableHead>
                        <TableHead>Current price</TableHead>
                        <TableHead>Estimated unit cost</TableHead>
                        <TableHead>Rule price</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pricingReviewQuery.data.lines.map((line: any) => (
                        <TableRow key={line.id}>
                          <TableCell>{line.description}</TableCell>
                          <TableCell>{formatCurrency(Number(line.unitPrice))}</TableCell>
                          <TableCell>
                            {line.estimatedCost == null ? "Missing" : (
                              <>
                                {formatCurrency(Number(line.estimatedCost))}
                                <span className="block text-xs text-muted-foreground">
                                  {line.unitCost == null ? "Unit cost unavailable" : `${formatCurrency(Number(line.unitCost))} per unit · ${({
                                    saved_estimate_cost: "saved estimate",
                                    inventory_cost: "inventory",
                                    assigned_technician_rate: "assigned technician",
                                    shop_fallback_rate: "shop default",
                                  } as Record<string, string>)[line.costSource] ?? line.costSource}`}
                                </span>
                              </>
                            )}
                          </TableCell>
                          <TableCell>{line.suggestedUnitPrice == null ? "—" : formatCurrency(Number(line.suggestedUnitPrice))}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {estimate.notes && (
        <Card>
          <CardContent className="p-4">
            <h4 className="font-semibold mb-2">Notes</h4>
            <p className="text-sm text-muted-foreground">{estimate.notes}</p>
          </CardContent>
        </Card>
      )}

      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Override minimum margin</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This estimate is below the configured minimum. Your reason will be saved with the sent estimate.
          </p>
          <Textarea
            value={overrideReason}
            onChange={(event) => setOverrideReason(event.target.value)}
            minLength={5}
            maxLength={500}
            placeholder="Explain why this estimate should be sent"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOverrideOpen(false)}>Cancel</Button>
            <Button
              onClick={() => sendWithReason(overrideReason.trim())}
              disabled={overrideReason.trim().length < 5 || overrideReason.trim().length > 500 || sendEstimate.isPending}
            >
              Send with override
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div ref={printRef} style={{ display: "none" }}>
        <h2>{shop?.shopName || "915motors"}</h2>
        {shopAddress.length > 0 && <div className="meta">{shopAddress.map((line, index) => <span key={index}>{index > 0 && " · "}{line}</span>)}</div>}
        {shopContact.length > 0 && <div className="meta">{shopContact.join(" · ")}</div>}
        {shop?.ein && <div className="meta">Tax ID: {shop.ein}</div>}
        {shop?.additionalInfo && <div className="meta">{shop.additionalInfo}</div>}
        <h1>Estimate Revision #{estimate.revisionNo}</h1>
        <div className="meta">
          Customer: {(estimate.customerSnapshot as any)?.firstName} {(estimate.customerSnapshot as any)?.lastName} &bull;
          Vehicle: {(estimate.vehicleSnapshot as any)?.year} {(estimate.vehicleSnapshot as any)?.make} {(estimate.vehicleSnapshot as any)?.model} &bull;
          Status: {status}
        </div>
        <table>
          <thead><tr><th>Description</th><th>Type</th><th>Quantity / Hours</th><th>Unit Price / Hourly Rate</th><th>Amount</th></tr></thead>
          <tbody>
            {estimate.items?.map((item: any) => (
              <tr key={item.id}>
                <td>{item.description}</td>
                <td style={{ textTransform: "capitalize" }}>{item.kind}</td>
                <td>{item.kind === "labor" ? (item.estimatedHours ?? item.quantity) : item.quantity}</td>
                <td>{formatCurrency(Number(item.unitPrice))}</td>
                <td>{formatCurrency(Number(item.total))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="totals">
          <div><span>Subtotal</span><span>{formatCurrency(Number(estimate.subtotal))}</span></div>
          <div><span>Tax</span><span>{formatCurrency(Number(estimate.taxAmount))}</span></div>
          <div className="grand"><span>Total</span><span>{formatCurrency(Number(estimate.total))}</span></div>
        </div>
      </div>
    </div>
  );
}
