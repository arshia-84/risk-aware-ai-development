// Tests for the dimension normalization added to fix empty "Risk breakdown"
// bars: when the LLM returns all-zero dimensions (it copies the schema
// example's `0` placeholders), the bars render at 0% even though the policy
// engine pins a real score/tier. `normalizeRiskDimensions` back-fills
// non-zero dimensions from the score + category/domain.

import { describe, expect, it } from "vitest";
import {
  averageRiskDimensions,
  isZeroRiskDimensions,
  normalizeRiskDimensions,
  parseRiskDimensions,
} from "@lib/risk/dimensions";
import type { RiskDimensions } from "@lib/risk/types";

const REAL: RiskDimensions = {
  dataSensitivity: 70,
  authAuthzImpact: 85,
  financialBillingExposure: 30,
  infraSchemaMutation: 45,
  externalApiBlastRadius: 40,
};

const ZEROS: RiskDimensions = {
  dataSensitivity: 0,
  authAuthzImpact: 0,
  financialBillingExposure: 0,
  infraSchemaMutation: 0,
  externalApiBlastRadius: 0,
};

describe("isZeroRiskDimensions", () => {
  it("is true for null/undefined and an all-zero record", () => {
    expect(isZeroRiskDimensions(null)).toBe(true);
    expect(isZeroRiskDimensions(undefined)).toBe(true);
    expect(isZeroRiskDimensions(ZEROS)).toBe(true);
  });

  it("is false as soon as one dimension is non-zero", () => {
    expect(isZeroRiskDimensions({ ...ZEROS, dataSensitivity: 1 })).toBe(false);
    expect(isZeroRiskDimensions(REAL)).toBe(false);
  });
});

describe("normalizeRiskDimensions", () => {
  it("preserves non-zero LLM dimensions unchanged", () => {
    expect(normalizeRiskDimensions(REAL, 80, { domain: "security" })).toEqual(REAL);
  });

  it("back-fills all-zero dimensions from the score, primary dim = score, others = half", () => {
    const result = normalizeRiskDimensions(ZEROS, 80, { domain: "security" });
    expect(result).not.toBeNull();
    // security → authAuthzImpact is the primary dimension → full score.
    expect(result!.authAuthzImpact).toBe(80);
    // Every other dimension gets half the score (non-zero → bar is filled).
    expect(result!.dataSensitivity).toBe(40);
    expect(result!.financialBillingExposure).toBe(40);
    expect(result!.infraSchemaMutation).toBe(40);
    expect(result!.externalApiBlastRadius).toBe(40);
  });

  it("uses the financial dimension for payments category", () => {
    const result = normalizeRiskDimensions(ZEROS, 88, { category: "PAYMENTS" });
    expect(result!.financialBillingExposure).toBe(88);
    expect(result!.authAuthzImpact).toBe(44);
  });

  it("uses the data dimension for DATA category", () => {
    const result = normalizeRiskDimensions(ZEROS, 75, { category: "DATA" });
    expect(result!.dataSensitivity).toBe(75);
  });

  it("uses the external-api dimension for integration domain", () => {
    const result = normalizeRiskDimensions(ZEROS, 72, { domain: "integration" });
    expect(result!.externalApiBlastRadius).toBe(72);
  });

  it("falls back to authAuthzImpact when no recognised hint is given", () => {
    const result = normalizeRiskDimensions(ZEROS, 60, {});
    expect(result!.authAuthzImpact).toBe(60);
  });

  it("leaves null dimensions null when the score is 0 (nothing to derive)", () => {
    expect(normalizeRiskDimensions(null, 0, { domain: "security" })).toBeNull();
  });

  it("leaves all-zero dimensions unchanged when the score is 0", () => {
    expect(normalizeRiskDimensions(ZEROS, 0, { domain: "security" })).toEqual(ZEROS);
  });

  it("clamps the fallback score to [0, 100]", () => {
    const result = normalizeRiskDimensions(ZEROS, 150, { domain: "security" });
    expect(result!.authAuthzImpact).toBe(100);
  });

  it("produces dimensions that parse back through parseRiskDimensions", () => {
    const normalized = normalizeRiskDimensions(ZEROS, 80, { domain: "security" })!;
    expect(parseRiskDimensions(normalized)).toEqual(normalized);
  });

  it("produces dimensions that average (non-null) so the chart bars are filled", () => {
    const normalized = normalizeRiskDimensions(ZEROS, 80, { domain: "security" })!;
    const avg = averageRiskDimensions([normalized, normalized]);
    expect(avg).not.toBeNull();
    // Every averaged dimension is non-zero → no empty bars.
    for (const value of Object.values(avg!)) {
      expect(value).toBeGreaterThan(0);
    }
  });
});
