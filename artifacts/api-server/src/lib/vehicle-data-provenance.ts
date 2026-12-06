export interface DataProvenance {
  source: string;
  dataType: string;
  verified: false;
  generatedAt?: string;
  retrievedAt?: string;
  warning: string;
}

export function createAiDraftProvenance(
  dataType: string,
  warning: string,
  generatedAt = new Date(),
): DataProvenance {
  return {
    source: "Google Gemini",
    dataType,
    verified: false,
    generatedAt: generatedAt.toISOString(),
    warning,
  };
}

export function createNhtsaIdentityProvenance(
  retrievedAt = new Date(),
): DataProvenance {
  return {
    source: "NHTSA vPIC",
    dataType: "manufacturer-reported vehicle identity",
    verified: false,
    retrievedAt: retrievedAt.toISOString(),
    warning:
      "Identity data only. Engine/trim details may be incomplete; this is not verified repair, labor, maintenance, fluid, or filter data.",
  };
}
