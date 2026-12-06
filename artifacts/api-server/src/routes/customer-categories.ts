import { Router } from "express";
import { db } from "@workspace/db";
import {
  customerCategoriesTable, customersTable, laborPricingRulesTable, partsPricingRulesTable,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { getUser, requirePermission } from "../lib/auth.js";
import { hasOverlappingLaborRule, hasOverlappingPartsRule } from "../lib/pricing-rule-validation.js";

const router: Router = Router();
router.use(requirePermission("customers", "view"));

router.get("/", async (_req, res) => {
  const categories = await db
    .select({
      id: customerCategoriesTable.id,
      name: customerCategoriesTable.name,
      description: customerCategoriesTable.description,
      laborRate: customerCategoriesTable.laborRate,
      partsMarkup: customerCategoriesTable.partsMarkup,
      minimumMarginPct: customerCategoriesTable.minimumMarginPct,
      createdAt: customerCategoriesTable.createdAt,
      updatedAt: customerCategoriesTable.updatedAt,
      customerCount: sql<number>`(select count(*) from customers where category_id = ${customerCategoriesTable.id})`,
    })
    .from(customerCategoriesTable)
    .orderBy(customerCategoriesTable.name);
  res.json(categories);
});

router.post("/", requirePermission("customer_categories", "create"), async (req, res) => {
  const { name, description, laborRate, partsMarkup, minimumMarginPct } = req.body;
  const minimum = Number(minimumMarginPct ?? 0);
  if (!Number.isFinite(minimum) || minimum < 0 || minimum > 100) return res.status(400).json({ error: "Minimum margin must be from 0 to 100 percent" });
  const [category] = await db
    .insert(customerCategoriesTable)
    .values({ name, description, laborRate: String(laborRate ?? 120), partsMarkup: String(partsMarkup ?? 0), minimumMarginPct: String(minimum) })
    .returning();
  res.status(201).json(category);
});

router.get("/:id", async (req, res) => {
  const [category] = await db
    .select()
    .from(customerCategoriesTable)
    .where(eq(customerCategoriesTable.id, Number(req.params.id)));
  if (!category) return res.status(404).json({ error: "Category not found" });
  res.json(category);
});

router.put("/:id", requirePermission("customer_categories", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const { name, description, laborRate, partsMarkup, minimumMarginPct } = req.body;
  const minimum = minimumMarginPct === undefined ? undefined : Number(minimumMarginPct);
  if (minimum !== undefined && (!Number.isFinite(minimum) || minimum < 0 || minimum > 100)) return res.status(400).json({ error: "Minimum margin must be from 0 to 100 percent" });
  const [category] = await db
    .update(customerCategoriesTable)
    .set({
      name,
      description,
      laborRate: String(laborRate),
      partsMarkup: String(partsMarkup),
      ...(minimum === undefined ? {} : { minimumMarginPct: String(minimum) }),
      updatedAt: new Date(),
    })
    .where(eq(customerCategoriesTable.id, id))
    .returning();
  if (!category) return res.status(404).json({ error: "Category not found" });
  res.json(category);
});

const dateOnly = (value: unknown, field: string): string => {
  const parsed = typeof value === "string" ? new Date(`${value}T00:00:00.000Z`) : new Date(Number.NaN);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw Object.assign(new Error(`${field} must be a valid YYYY-MM-DD date`), { status: 400 });
  }
  return value;
};
const moneyValue = (value: unknown, field: string, nullable = false): string | null => {
  if (nullable && (value === null || value === "")) return null;
  const text = String(value ?? "");
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(text)) throw Object.assign(new Error(`${field} must be a non-negative amount with up to two decimals`), { status: 400 });
  return Number(text).toFixed(2);
};
const percentValue = (value: unknown, field: string, max = 100): string => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > max) throw Object.assign(new Error(`${field} must be from 0 to ${max} percent`), { status: 400 });
  return amount.toFixed(2);
};
const ruleError = (res: any, error: unknown) => {
  const status = (error as any)?.status;
  if (status) { res.status(status).json({ error: (error as Error).message }); return true; }
  return false;
};

router.get("/:id/pricing-rules", async (req, res) => {
  const categoryId = Number(req.params.id);
  const [category] = await db.select({ id: customerCategoriesTable.id }).from(customerCategoriesTable)
    .where(eq(customerCategoriesTable.id, categoryId));
  if (!category) return res.status(404).json({ error: "Category not found" });
  const [parts, labor] = await Promise.all([
    db.select().from(partsPricingRulesTable).where(eq(partsPricingRulesTable.categoryId, categoryId)).orderBy(partsPricingRulesTable.effectiveFrom),
    db.select().from(laborPricingRulesTable).where(eq(laborPricingRulesTable.categoryId, categoryId)).orderBy(laborPricingRulesTable.effectiveFrom),
  ]);
  res.json({ parts, labor });
});

router.post("/:id/parts-pricing-rules", requirePermission("customer_categories", "edit"), async (req, res) => {
  try {
    const categoryId = Number(req.params.id);
    const minCost = moneyValue(req.body.minCost, "Minimum part cost")!;
    const maxCostExclusive = moneyValue(req.body.maxCostExclusive, "Exclusive maximum part cost", true);
    const markupPct = percentValue(req.body.markupPct, "Markup", 1000);
    const minimumMarginPct = percentValue(req.body.minimumMarginPct ?? 0, "Minimum margin");
    const effectiveFrom = dateOnly(req.body.effectiveFrom, "Effective start");
    const effectiveTo = req.body.effectiveTo ? dateOnly(req.body.effectiveTo, "Effective end") : null;
    if (maxCostExclusive !== null && Number(maxCostExclusive) <= Number(minCost)) throw Object.assign(new Error("Maximum part cost must be above the minimum"), { status: 400 });
    if (effectiveTo !== null && effectiveTo <= effectiveFrom) throw Object.assign(new Error("Effective end must be after the start date"), { status: 400 });
    const result = await db.transaction(async (tx) => {
      const [category] = await tx.select({ id: customerCategoriesTable.id }).from(customerCategoriesTable)
        .where(eq(customerCategoriesTable.id, categoryId)).for("update");
      if (!category) throw Object.assign(new Error("Category not found"), { status: 404 });
      const existing = await tx.select().from(partsPricingRulesTable).where(eq(partsPricingRulesTable.categoryId, categoryId));
      // Locking the category row makes concurrent rule creates re-check after the first commit.
      const overlap = hasOverlappingPartsRule(
        { minCost, maxCostExclusive, effectiveFrom, effectiveTo },
        existing,
      );
      if (overlap) throw Object.assign(new Error("Part cost bands cannot overlap during the same effective dates"), { status: 409 });
      const [rule] = await tx.insert(partsPricingRulesTable).values({
        categoryId, minCost, maxCostExclusive, markupPct, minimumMarginPct, effectiveFrom, effectiveTo,
        createdById: getUser(req)?.id ?? null, updatedById: getUser(req)?.id ?? null,
      }).returning();
      return rule;
    });
    res.status(201).json(result);
  } catch (error) {
    if (!ruleError(res, error)) throw error;
  }
});

router.post("/:id/labor-pricing-rules", requirePermission("customer_categories", "edit"), async (req, res) => {
  try {
    const categoryId = Number(req.params.id);
    const hourlyRate = moneyValue(req.body.hourlyRate, "Hourly rate")!;
    const minimumMarginPct = percentValue(req.body.minimumMarginPct ?? 0, "Minimum margin");
    const effectiveFrom = dateOnly(req.body.effectiveFrom, "Effective start");
    const effectiveTo = req.body.effectiveTo ? dateOnly(req.body.effectiveTo, "Effective end") : null;
    if (effectiveTo !== null && effectiveTo <= effectiveFrom) throw Object.assign(new Error("Effective end must be after the start date"), { status: 400 });
    const result = await db.transaction(async (tx) => {
      const [category] = await tx.select({ id: customerCategoriesTable.id }).from(customerCategoriesTable)
        .where(eq(customerCategoriesTable.id, categoryId)).for("update");
      if (!category) throw Object.assign(new Error("Category not found"), { status: 404 });
      const existing = await tx.select().from(laborPricingRulesTable).where(eq(laborPricingRulesTable.categoryId, categoryId));
      // The category row lock serializes simultaneous creates of dated labor rates.
      if (hasOverlappingLaborRule({ effectiveFrom, effectiveTo }, existing)) {
        throw Object.assign(new Error("Labor rate periods cannot overlap"), { status: 409 });
      }
      const [rule] = await tx.insert(laborPricingRulesTable).values({
        categoryId, hourlyRate, minimumMarginPct, effectiveFrom, effectiveTo,
        createdById: getUser(req)?.id ?? null, updatedById: getUser(req)?.id ?? null,
      }).returning();
      return rule;
    });
    res.status(201).json(result);
  } catch (error) {
    if (!ruleError(res, error)) throw error;
  }
});

router.delete("/:id/parts-pricing-rules/:ruleId", requirePermission("customer_categories", "edit"), async (req, res) => {
  const [deleted] = await db.delete(partsPricingRulesTable).where(and(
    eq(partsPricingRulesTable.categoryId, Number(req.params.id)),
    eq(partsPricingRulesTable.id, Number(req.params.ruleId)),
  )).returning({ id: partsPricingRulesTable.id });
  if (!deleted) return res.status(404).json({ error: "Pricing rule not found" });
  res.status(204).send();
});

router.delete("/:id/labor-pricing-rules/:ruleId", requirePermission("customer_categories", "edit"), async (req, res) => {
  const [deleted] = await db.delete(laborPricingRulesTable).where(and(
    eq(laborPricingRulesTable.categoryId, Number(req.params.id)),
    eq(laborPricingRulesTable.id, Number(req.params.ruleId)),
  )).returning({ id: laborPricingRulesTable.id });
  if (!deleted) return res.status(404).json({ error: "Pricing rule not found" });
  res.status(204).send();
});

router.delete("/:id", requirePermission("customer_categories", "delete"), async (req, res) => {
  await db.delete(customerCategoriesTable).where(eq(customerCategoriesTable.id, Number(req.params.id)));
  res.status(204).send();
});

export default router;
