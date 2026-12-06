type Period = { effectiveFrom: string; effectiveTo: string | null };
type PartsBand = Period & { minCost: string; maxCostExclusive: string | null };

export function periodsOverlap(a: Period, b: Period) {
  return (a.effectiveTo === null || b.effectiveFrom < a.effectiveTo) &&
    (b.effectiveTo === null || a.effectiveFrom < b.effectiveTo);
}

export function partsBandsOverlap(a: PartsBand, b: PartsBand) {
  const costOverlap = (a.maxCostExclusive === null || Number(b.minCost) < Number(a.maxCostExclusive)) &&
    (b.maxCostExclusive === null || Number(a.minCost) < Number(b.maxCostExclusive));
  return costOverlap && periodsOverlap(a, b);
}

export function hasOverlappingPartsRule(candidate: PartsBand, existing: PartsBand[]) {
  return existing.some((rule) => partsBandsOverlap(candidate, rule));
}

export function hasOverlappingLaborRule(candidate: Period, existing: Period[]) {
  return existing.some((rule) => periodsOverlap(candidate, rule));
}
