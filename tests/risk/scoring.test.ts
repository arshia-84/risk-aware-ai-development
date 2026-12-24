import { describe, expect, it } from "vitest";
import {
  clampScore,
  computeComponentScore,
  computeOverallRiskScore,
  DIMENSION_WEIGHTS,
  overallTier,
  tierFromScore,
} from "@lib/risk/scoring";
import type { AnalyzedComponent, RiskDimensions } from "@lib/risk/types";
import type { RiskLevel } from "@lib/risk/types";

const ALL_ZERO: RiskDimensions = {
  dataSensitivity: 0,
  authAuthzImpact: 0,
  financialBillingExposure: 0,
  infraSchemaMutation: 0,
  externalApiBlastRadius: 0,
};

const ALL_HUNDRED: RiskDimensions = {
  dataSensitivity: 100,
  authAuthzImpact: 100,
  financialBillingExposure: 100,
  infraSchemaMutation: 100,
  externalApiBlastRadius: 100,
};

function fakeComponent(riskScore: number, riskLevel: RiskLevel): AnalyzedComponent {
  return {
    id: `c-${riskScore}-${riskLevel}`,
    title: "Test component",
    domain: "test",
    affectedLayers: ["backend"],
    riskDimensions: ALL_ZERO,
    riskScore,
    riskLevel,
    whyRisky: "test",
    whatCouldGoWrong: "test",
    recommendedAction: "test",
    status: "PENDING",
    policyOverride: null,
  };
}

describe("scoring — dimensions & weights", () => {
  it("weights sum to 1", () => {
    const total = Object.values(DIMENSION_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(Math.abs(total - 1)).toBeLessThan(1e-9);
  });

  it("computes the weighted composite correctly", () => {
    const dims = {
      dataSensitivity: 70,
      authAuthzImpact: 88,
      financialBillingExposure: 30,
      infraSchemaMutation: 45,
      externalApiBlastRadius: 35,
    };
    // 0.22*70 + 0.30*88 + 0.22*30 + 0.16*45 + 0.10*35
    const expected = 0.22 * 70 + 0.3 * 88 + 0.22 * 30 + 0.16 * 45 + 0.1 * 35;
    expect(computeComponentScore(dims)).toBe(Math.round(expected));
  });

  it("computes 0 for all-low dims and 100 for all-high", () => {
    expect(computeComponentScore(ALL_ZERO)).toBe(0);
    expect(computeComponentScore(ALL_HUNDRED)).toBe(100);
  });

  it("clamps out-of-range dimension values", () => {
    const dims = { ...ALL_ZERO, dataSensitivity: 250 };
    expect(computeComponentScore(dims)).toBeLessThanOrEqual(100);
    expect(computeComponentScore({ ...ALL_ZERO, dataSensitivity: -50 })).toBeGreaterThanOrEqual(0);
  });
});

describe("scoring — tier mapping", () => {
  it.each([
    [0, "LOW"],
    [39, "LOW"],
    [40, "MEDIUM"],
    [74, "MEDIUM"],
    [75, "HIGH"],
    [100, "HIGH"],
  ] as const)("score %i → %s", (score, expected) => {
    expect(tierFromScore(score)).toBe(expected);
  });
});

describe("scoring — overall aggregation", () => {
  it("computeOverallRiskScore favours HIGH-risk components (score-weighted)", () => {
    const components = [fakeComponent(10, "LOW"), fakeComponent(80, "HIGH")];
    const overall = computeOverallRiskScore(components);
    // weighted mean: (10*10 + 80*80) / (10 + 80) = 6500/90 ≈ 72.2
    expect(Math.round(6500 / 90)).toBe(overall);
  });

  it("falls back to equal weights when all components score 0", () => {
    const components = [fakeComponent(0, "LOW"), fakeComponent(0, "LOW")];
    expect(computeOverallRiskScore(components)).toBe(0);
  });

  it("overallTier is the worst component tier (any HIGH pins the project HIGH)", () => {
    const components = [
      fakeComponent(10, "LOW"),
      fakeComponent(50, "MEDIUM"),
      fakeComponent(80, "HIGH"),
    ];
    expect(overallTier(components)).toBe("HIGH");
    const mediumOnly = [fakeComponent(10, "LOW"), fakeComponent(50, "MEDIUM")];
    expect(overallTier(mediumOnly)).toBe("MEDIUM");
  });
});

describe("clampScore", () => {
  it("clamps and rounds", () => {
    expect(clampScore(-5)).toBe(0);
    expect(clampScore(150)).toBe(100);
    expect(clampScore(55.6)).toBe(56);
    expect(clampScore(Number.NaN)).toBe(0);
  });
});
