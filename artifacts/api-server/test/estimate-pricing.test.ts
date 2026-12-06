import test from "node:test";
import assert from "node:assert/strict";
import { evaluateEstimatePricing, getHistoricalPricingSnapshot, type PricingContext } from "../src/lib/estimate-pricing.ts";
import { hasOverlappingLaborRule, hasOverlappingPartsRule } from "../src/lib/pricing-rule-validation.ts";

const item = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  estimateRevisionId: 4,
  position: 1,
  kind: "part",
  description: "Test part",
  discountCode: null,
  quantity: "1.000",
  unitPrice: "20.00",
  priceIncludesTax: false,
  unitCost: "10.00",
  inventoryItemId: null,
  estimatedHours: null,
  warrantyMonths: null,
  warrantyMiles: null,
  ...overrides,
});

const context = (overrides: Partial<PricingContext> = {}) => ({
  revision: {
    id: 4,
    repairOrderId: 3,
    revisionNo: 1,
    kind: "estimate",
    status: "draft",
    customerSnapshot: { taxExempt: false },
    vehicleSnapshot: {},
    subtotal: "0.00",
    taxRateBps: 2000,
    taxAmount: "0.00",
    total: "0.00",
    publicToken: null,
    sentAt: null,
    createdById: 1,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    pricingSnapshot: null,
    marginOverrideReason: null,
    marginOverrideById: null,
    marginOverrideAt: null,
  },
  repairOrder: { assignedToId: 1 },
  category: { id: 2, name: "Fleet", laborRate: "120.00", partsMarkup: "10.00", minimumMarginPct: "0.00" },
  assignedHourlyRate: "50.00",
  shopLaborCostRate: "95.00",
  items: [item()] as any,
  partsRules: [{
    id: 8, categoryId: 2, minCost: "10.00", maxCostExclusive: "20.00",
    markupPct: "50.00", minimumMarginPct: "15.00", effectiveFrom: "2026-01-01",
    effectiveTo: "2026-02-01", createdById: null, updatedById: null,
    createdAt: new Date(), updatedAt: new Date(),
  }],
  laborRules: [],
  inventoryCosts: new Map<number, string>(),
  ...overrides,
}) as PricingContext;

test("cost bands include the lower bound, exclude the upper bound, and respect half-open dates", () => {
  const lowerBound = evaluateEstimatePricing(context(), "2026-01-01");
  assert.equal(lowerBound.lines[0].suggestedUnitPrice, "15.00");
  assert.equal(lowerBound.lines[0].pricingSource, "parts_rule");

  const upperBound = evaluateEstimatePricing(context({
    items: [item({ unitCost: "20.00" })] as any,
  }), "2026-01-15");
  assert.equal(upperBound.lines[0].suggestedUnitPrice, "22.00");
  assert.equal(upperBound.lines[0].pricingSource, "category_markup");

  const endDate = evaluateEstimatePricing(context(), "2026-02-01");
  assert.equal(endDate.lines[0].suggestedUnitPrice, "11.00");
  assert.equal(endDate.lines[0].pricingSource, "category_markup");
});

test("margin excludes sales tax, removes embedded tax, and subtracts discounts", () => {
  const result = evaluateEstimatePricing(context({
    items: [
      item({ id: 1, position: 1, unitPrice: "120.00", unitCost: "60.00", priceIncludesTax: true }),
      item({ id: 2, position: 2, kind: "labor", description: "Labor", unitPrice: "100.00", unitCost: "50.00" }),
      item({ id: 3, position: 3, kind: "discount", description: "Discount", unitPrice: "10.00", unitCost: null }),
    ] as any,
  }));
  assert.equal(result.netRevenue, "190.00");
  assert.equal(result.knownCosts, "110.00");
  assert.equal(result.projectedGrossProfit, "80.00");
  assert.equal(result.projectedMarginPct, 42.11);
  assert.equal(result.totals.subtotal, "210.00");
  assert.equal(result.totals.taxAmount, "18.00");
  assert.equal(result.totals.total, "228.00");
});

test("unknown line costs make the projected margin incomplete instead of overstating it", () => {
  const result = evaluateEstimatePricing(context({
    category: { id: 2, name: "Fleet", laborRate: "120.00", partsMarkup: "10.00", minimumMarginPct: "0.00" },
    items: [item({ unitCost: null })] as any,
  }));
  assert.equal(result.projectedMarginPct, null);
  assert.equal(result.marginComplete, false);
  assert.deepEqual(result.missingCosts.map((missing) => missing.description), ["Test part"]);
});

test("below-minimum estimates are flagged using the configured category threshold", () => {
  const result = evaluateEstimatePricing(context({
    category: { id: 2, name: "Fleet", laborRate: "120.00", partsMarkup: "10.00", minimumMarginPct: "20.00" },
    items: [item({ unitPrice: "100.00", unitCost: "90.00" })] as any,
  }));
  assert.equal(result.projectedMarginPct, 10);
  assert.equal(result.belowMinimum, true);
});

test("part and labor rules reject concurrent overlapping periods but allow adjacent boundaries", () => {
  const savedPartsBand = {
    minCost: "10.00",
    maxCostExclusive: "20.00",
    effectiveFrom: "2026-01-01",
    effectiveTo: "2026-03-01",
  };
  assert.equal(hasOverlappingPartsRule({
    minCost: "15.00",
    maxCostExclusive: "25.00",
    effectiveFrom: "2026-02-01",
    effectiveTo: "2026-04-01",
  }, [savedPartsBand]), true);
  assert.equal(hasOverlappingPartsRule({
    minCost: "20.00",
    maxCostExclusive: "30.00",
    effectiveFrom: "2026-01-01",
    effectiveTo: "2026-03-01",
  }, [savedPartsBand]), false);
  assert.equal(hasOverlappingLaborRule(
    { effectiveFrom: "2026-03-01", effectiveTo: "2026-04-01" },
    [{ effectiveFrom: "2026-01-01", effectiveTo: "2026-03-01" }],
  ), false);
  assert.equal(hasOverlappingLaborRule(
    { effectiveFrom: "2026-02-28", effectiveTo: "2026-04-01" },
    [{ effectiveFrom: "2026-01-01", effectiveTo: "2026-03-01" }],
  ), true);
});

test("sent estimates continue showing their saved snapshot after rules change", () => {
  const sentSnapshot = {
    revisionId: 4,
    projectedMarginPct: 33.5,
    lines: [{ unitPrice: "100.00", unitCost: "60.00", markupPct: "66.67" }],
  };
  assert.deepEqual(getHistoricalPricingSnapshot(4, "sent", sentSnapshot), sentSnapshot);
  assert.equal(getHistoricalPricingSnapshot(4, "sent", null)?.historicalSnapshotAvailable, false);
  assert.equal(getHistoricalPricingSnapshot(4, "draft", sentSnapshot), null);
});
