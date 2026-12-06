import assert from "node:assert/strict";
import test from "node:test";
import {
  createAiDraftProvenance,
  createNhtsaIdentityProvenance,
} from "../src/lib/vehicle-data-provenance.js";

test("AI draft provenance cannot be mistaken for verified repair data", () => {
  const result = createAiDraftProvenance(
    "AI-generated estimate approximation",
    "Confirm all values before use.",
    new Date("2026-12-06T12:00:00.000Z"),
  );

  assert.deepEqual(result, {
    source: "Google Gemini",
    dataType: "AI-generated estimate approximation",
    verified: false,
    generatedAt: "2026-12-06T12:00:00.000Z",
    warning: "Confirm all values before use.",
  });
});

test("NHTSA provenance is limited to vehicle identity, not service specifications", () => {
  const result = createNhtsaIdentityProvenance(
    new Date("2026-12-06T12:00:00.000Z"),
  );

  assert.equal(result.source, "NHTSA vPIC");
  assert.equal(result.dataType, "manufacturer-reported vehicle identity");
  assert.equal(result.verified, false);
  assert.equal(result.retrievedAt, "2026-12-06T12:00:00.000Z");
  assert.match(result.warning, /not verified repair, labor, maintenance, fluid, or filter data/i);
});
