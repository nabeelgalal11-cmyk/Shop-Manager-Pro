import { Router, type IRouter } from "express";
import { db, declinedWorkRecommendationsTable, estimateRevisionsTable, repairOrdersTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { getUser, requirePermission } from "../lib/auth.js";
import {
  WorkflowError, completeRepairOrder, createFinalInvoice, createRepairOrder,
  createRevision, getRepairOrderWorkflow, performWorkItem, cancelRepairOrder,
  replaceDraftItems, resendRevision, sendRevision, updateIntake,
  carryForwardDeclinedWork, getDeclinedWorkHistory, listDeclinedWork, updateDeclinedWork,
} from "../lib/repair-workflow.js";
import { applyEstimatePricing, getEstimatePricingReview } from "../lib/estimate-pricing.js";

const router: IRouter = Router();
const id = (raw: string | string[] | undefined) => Number(Array.isArray(raw) ? raw[0] : raw);
const positiveId = (value: unknown, field: string) => {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !/^[1-9]\d*$/.test(value))) {
    throw new WorkflowError(`Invalid ${field}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new WorkflowError(`Invalid ${field}`);
  return parsed;
};
const sendError = (res: any, error: unknown) => {
  if (error instanceof WorkflowError) { res.status(error.status).json({ error: error.message }); return; }
  throw error;
};
const canOperate = (req: any, assignedToId: number | null) => {
  const user = getUser(req);
  return !!user && (user.roles.includes("admin") || user.roles.includes("manager") || assignedToId === user.id);
};
const hasManagerOverride = (req: any) => {
  const user = getUser(req);
  return !!user && (user.roles.includes("admin") || user.roles.includes("manager"));
};
/** Commercial access is aggregate-scoped. Missing and unauthorized IDs both
 * return the same 403 so guessed cross-aggregate identifiers disclose nothing. */
async function requireCommercialRoAccess(req: any, repairOrderId: number) {
  const user = getUser(req);
  if (!user) throw new WorkflowError("Commercial repair order access denied", 403);
  const [ro] = await db.select({ id: repairOrdersTable.id, createdById: repairOrdersTable.createdById })
    .from(repairOrdersTable).where(eq(repairOrdersTable.id, repairOrderId));
  if (!ro || (!hasManagerOverride(req) && (!user.roles.includes("advisor") || ro.createdById !== user.id))) {
    throw new WorkflowError("Commercial repair order access denied", 403);
  }
  return ro;
}
async function requireCommercialRevisionAccess(req: any, revisionId: number) {
  const [revision] = await db.select({ repairOrderId: estimateRevisionsTable.repairOrderId })
    .from(estimateRevisionsTable).where(eq(estimateRevisionsTable.id, revisionId));
  if (!revision) throw new WorkflowError("Commercial repair order access denied", 403);
  await requireCommercialRoAccess(req, revision.repairOrderId);
  return revision;
}

function requireAdvisorOrManager(req: any) {
  const user = getUser(req);
  if (!user || !user.roles.some((role) => ["admin", "manager", "advisor"].includes(role))) {
    throw new WorkflowError("Only advisors or managers may manage declined-work recommendations", 403);
  }
  return user;
}
async function requireRecommendationAccess(req: any, recommendationId: number) {
  const user = requireAdvisorOrManager(req);
  const [row] = await db.select({ sourceRepairOrderId: declinedWorkRecommendationsTable.sourceRepairOrderId })
    .from(declinedWorkRecommendationsTable)
    .where(eq(declinedWorkRecommendationsTable.id, recommendationId));
  if (!row) throw new WorkflowError("Recommendation not found", 404);
  await requireCommercialRoAccess(req, row.sourceRepairOrderId);
  return user;
}

router.get("/", requirePermission("repair_orders", "view"), async (req, res): Promise<void> => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const assignedTo = Number(req.query.assignedTo);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const conditions = [];
  if (status) conditions.push(eq(repairOrdersTable.status, status as any));
  if (Number.isSafeInteger(assignedTo) && assignedTo > 0) conditions.push(eq(repairOrdersTable.assignedToId, assignedTo));
  const where = conditions.length ? and(...conditions) : undefined;
  const orders = await db.select().from(repairOrdersTable)
    .where(where)
    .orderBy(desc(repairOrdersTable.openedAt))
    .limit(limit)
    .offset((page - 1) * limit);
  res.json(orders);
});
router.get("/declined-work", requirePermission("estimates", "view"), async (req, res): Promise<void> => {
  try {
    const user = requireAdvisorOrManager(req);
    const positive = (value: unknown, key: string): number | undefined => {
      if (value === undefined) return undefined;
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n <= 0) throw new WorkflowError(`Invalid ${key}`);
      return n;
    };
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new WorkflowError("Invalid page limit or offset");
    }
    const status = req.query.status;
    const priority = req.query.priority;
    if (status !== undefined && !["active", "open", "deferred", "completed_elsewhere", "superseded", "closed", "carried_forward"].includes(String(status))) {
      throw new WorkflowError("Invalid recommendation status");
    }
    if (priority !== undefined && !["low", "normal", "high", "urgent"].includes(String(priority))) {
      throw new WorkflowError("Invalid recommendation priority");
    }
    const rows = await listDeclinedWork({
      customerId: positive(req.query.customerId, "customerId"),
      vehicleId: positive(req.query.vehicleId, "vehicleId"),
      assignedToId: positive(req.query.assignedToId, "assignedToId"),
      status: status as any, priority: priority as any, limit, offset,
      createdById: user.roles.includes("advisor") && !hasManagerOverride(req) ? user.id : undefined,
    });
    res.json({ data: rows });
  } catch (error) { sendError(res, error); }
});
router.post("/declined-work/carry-forward", requirePermission("estimates", "create"), async (req, res): Promise<void> => {
  try {
    const user = requireAdvisorOrManager(req);
    if (!Array.isArray(req.body?.recommendationIds) || !req.body.recommendationIds.length ||
        req.body.recommendationIds.length > 100 || !Array.isArray(req.body?.items)) {
      throw new WorkflowError("Choose recommendations and review their current prices");
    }
    const targetRepairOrderId = positiveId(req.body.targetRepairOrderId, "repair order ID");
    const recommendationIds = req.body.recommendationIds.map((value: unknown) => positiveId(value, "recommendation ID"));
    if (new Set(recommendationIds).size !== recommendationIds.length ||
        req.body.items.some((item: any) => !item || !Number.isSafeInteger(Number(item.recommendationId)) ||
          Number(item.recommendationId) <= 0 || !Number.isFinite(Number(item.quantity)) ||
          Number(item.quantity) <= 0 || !Number.isFinite(Number(item.unitPrice)) || Number(item.unitPrice) < 0 ||
          (item.priceIncludesTax !== undefined && typeof item.priceIncludesTax !== "boolean"))) {
      throw new WorkflowError("Each selected item needs one valid quantity and current unit price");
    }
    await requireCommercialRoAccess(req, targetRepairOrderId);
    for (const recommendationId of recommendationIds) {
      await requireRecommendationAccess(req, recommendationId);
    }
    res.status(201).json(await carryForwardDeclinedWork({
      targetRepairOrderId,
      recommendationIds,
      items: req.body.items.map((item: any) => ({
        recommendationId: positiveId(item.recommendationId, "recommendation ID"),
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        priceIncludesTax: item.priceIncludesTax,
      })),
    }, user.id));
  } catch (error) { sendError(res, error); }
});
router.patch("/declined-work/:id", requirePermission("estimates", "edit"), async (req, res): Promise<void> => {
  try {
    const recommendationId = positiveId(req.params.id, "recommendation ID");
    const user = await requireRecommendationAccess(req, recommendationId);
    if (!hasManagerOverride(req) && req.body?.assignedToId !== undefined && req.body.assignedToId !== user.id && req.body.assignedToId !== null) {
      throw new WorkflowError("Advisors may assign a recommendation only to themselves", 403);
    }
    if (req.body?.priority !== undefined && !["low", "normal", "high", "urgent"].includes(req.body.priority)) throw new WorkflowError("Invalid priority");
    if (req.body?.status !== undefined && !["open", "deferred", "completed_elsewhere", "superseded", "closed"].includes(req.body.status)) throw new WorkflowError("Invalid recommendation status");
    if (req.body?.assignedToId !== undefined && req.body.assignedToId !== null && (!Number.isSafeInteger(Number(req.body.assignedToId)) || Number(req.body.assignedToId) <= 0)) throw new WorkflowError("Invalid assignee");
    if (req.body?.nextFollowUpAt !== undefined && req.body.nextFollowUpAt !== null &&
        (typeof req.body.nextFollowUpAt !== "string" || Number.isNaN(new Date(req.body.nextFollowUpAt).getTime()))) throw new WorkflowError("Invalid follow-up date");
    if (req.body?.resolutionNote !== undefined && req.body.resolutionNote !== null &&
        (typeof req.body.resolutionNote !== "string" || req.body.resolutionNote.length > 1000)) throw new WorkflowError("Resolution note must be 1,000 characters or fewer");
    res.json(await updateDeclinedWork(recommendationId, {
      status: req.body.status,
      priority: req.body.priority,
      assignedToId: req.body.assignedToId === undefined ? undefined : req.body.assignedToId === null ? null : Number(req.body.assignedToId),
      nextFollowUpAt: req.body.nextFollowUpAt,
      resolutionNote: req.body.resolutionNote,
    }, user.id));
  } catch (error) { sendError(res, error); }
});
router.get("/declined-work/:id/history", requirePermission("estimates", "view"), async (req, res): Promise<void> => {
  try {
    const recommendationId = positiveId(req.params.id, "recommendation ID");
    await requireRecommendationAccess(req, recommendationId);
    res.json({ data: await getDeclinedWorkHistory(recommendationId) });
  } catch (error) { sendError(res, error); }
});
router.post("/", requirePermission("repair_orders", "create"), async (req, res): Promise<void> => {
  try { res.status(201).json(await createRepairOrder(req.body, getUser(req)!.id)); } catch (error) { sendError(res, error); }
});
router.get("/:id", requirePermission("repair_orders", "view"), async (req, res): Promise<void> => {
  try { res.json(await getRepairOrderWorkflow(id(req.params.id))); } catch (error) { sendError(res, error); }
});
router.patch("/:id/intake", requirePermission("repair_orders", "edit"), async (req, res): Promise<void> => {
  try {
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "openedAt") && !hasManagerOverride(req)) {
      throw new WorkflowError("Only a manager may change the work-order date", 403);
    }
    const workflow = await getRepairOrderWorkflow(id(req.params.id));
    if (!canOperate(req, workflow.repairOrder.assignedToId)) throw new WorkflowError("Only the assigned technician or manager may update this repair order", 403);
    res.json(await updateIntake(workflow.repairOrder.id, Number(req.body.version), req.body, getUser(req)!.id));
  } catch (error) { sendError(res, error); }
});
router.post("/:id/revisions", requirePermission("estimates", "create"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => role === "manager" || role === "admin" || role === "advisor")) throw new WorkflowError("Only advisors or managers may create revisions", 403);
    const repairOrderId = id(req.params.id);
    await requireCommercialRoAccess(req, repairOrderId);
    res.status(201).json(await createRevision(repairOrderId, req.body.kind === "supplement" ? "supplement" : "estimate", user.id, Number(req.body.taxRateBps ?? 0)));
  } catch (error) { sendError(res, error); }
});
router.put("/revisions/:revisionId/items", requirePermission("estimates", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => ["admin", "manager", "advisor"].includes(role))) throw new WorkflowError("Only advisors or managers may edit revisions", 403);
    const revisionId = id(req.params.revisionId);
    await requireCommercialRevisionAccess(req, revisionId);
    res.json(await replaceDraftItems(revisionId, req.body.items ?? [], user.id));
  } catch (error) { sendError(res, error); }
});
router.get("/revisions/:revisionId/pricing-review", requirePermission("estimates", "view"), async (req, res): Promise<void> => {
  try {
    const revisionId = id(req.params.revisionId);
    await requireCommercialRevisionAccess(req, revisionId);
    res.json(await getEstimatePricingReview(revisionId));
  } catch (error) { sendError(res, error); }
});
router.post("/revisions/:revisionId/pricing-apply", requirePermission("estimates", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => ["admin", "manager", "advisor"].includes(role))) throw new WorkflowError("Only advisors or managers may apply estimate pricing", 403);
    const revisionId = id(req.params.revisionId);
    await requireCommercialRevisionAccess(req, revisionId);
    res.json(await applyEstimatePricing(revisionId, user.id));
  } catch (error) { sendError(res, error); }
});
router.post("/revisions/:revisionId/send", requirePermission("estimates", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => ["admin", "manager", "advisor"].includes(role))) throw new WorkflowError("Only advisors or managers may send revisions", 403);
    const revisionId = id(req.params.revisionId);
    await requireCommercialRevisionAccess(req, revisionId);
    res.json(await sendRevision(revisionId, user.id, req.body?.marginOverrideReason));
  } catch (error) { sendError(res, error); }
});
router.post("/revisions/:revisionId/resend", requirePermission("estimates", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => ["admin", "manager", "advisor"].includes(role))) throw new WorkflowError("Only advisors or managers may resend revisions", 403);
    const revisionId = id(req.params.revisionId);
    await requireCommercialRevisionAccess(req, revisionId);
    res.json(await resendRevision(revisionId));
  } catch (error) { sendError(res, error); }
});
router.post("/work-items/:workItemId/perform", requirePermission("repair_orders", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    res.json(await performWorkItem(id(req.params.workItemId), user.id, user.roles.includes("admin") || user.roles.includes("manager")));
  } catch (error) { sendError(res, error); }
});
router.post("/:id/complete", requirePermission("repair_orders", "edit"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => role === "admin" || role === "manager")) throw new WorkflowError("Only managers may complete repair orders", 403);
    res.json(await completeRepairOrder(id(req.params.id), user.id));
  } catch (error) { sendError(res, error); }
});
router.post("/:id/cancel", requirePermission("repair_orders", "delete"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => role === "admin" || role === "manager")) throw new WorkflowError("Only managers may cancel repair orders", 403);
    res.json(await cancelRepairOrder(id(req.params.id), String(req.body.reason ?? ""), user.id));
  } catch (error) { sendError(res, error); }
});
router.post("/:id/invoice", requirePermission("invoices", "create"), async (req, res): Promise<void> => {
  try {
    const user = getUser(req)!;
    if (!user.roles.some((role) => ["admin", "manager", "finance"].includes(role))) throw new WorkflowError("Only finance or managers may create final invoices", 403);
    // Resolve the aggregate before mutation so guessed IDs cannot bypass the
    // commercial role/object gate.
    await getRepairOrderWorkflow(id(req.params.id));
    res.status(201).json(await createFinalInvoice(id(req.params.id), user.id));
  } catch (error) { sendError(res, error); }
});
router.all("/:id", (_req, res): void => { res.status(405).json({ error: "Use explicit repair-order workflow actions" }); });
export default router;