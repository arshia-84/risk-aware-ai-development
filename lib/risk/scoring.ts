// Risk scoring — weighted 5-dimension composite (0–100) + tier mapping.
//
// The weights below are a Phase 1 choice documented in PHASE_0_NOTES /
// PHASE_1_NOTES. The spec (02_AI_RISK_CLASSIFICATION_ENGINE.md) fixes the 5
// dimensions and the policy/override behavior, but does not fix numeric weights
// or tier thresholds, so we pick defensible defaults and make them constants.

import type { AnalyzedComponent, RiskDimensions, RiskLevel } from "./types";

/** Weights per dimension; must sum to 1. */
export const DIMENSION_WEIGHTS: Record<keyof RiskDimensions, number> = {
  dataSensitivity: 0.22,
  authAuthzImpact: 0.3,
  financialBillingExposure: 0.22,
  infraSchemaMutation: 0.16,
  externalApiBlastRadius: 0.1,
};

export const DIMENSION_LABELS: Record<keyof RiskDimensions, string> = {
  dataSensitivity: "Data Sensitivity",
  authAuthzImpact: "Auth/AuthZ Impact",
  financialBillingExposure: "Financial/Billing Exposure",
  infraSchemaMutation: "Infra/Schema Mutation",
  externalApiBlastRadius: "External API Blast Radius",
};

/** Clamp a number to [0, 100] and round to an integer. */
export function clampScore(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Weighted composite across the 5 dimensions. Result is clamped to 0–100. */
export function computeComponentScore(dimensions: RiskDimensions): number {
  let total = 0;
  let weightSum = 0;
  for (const key of Object.keys(DIMENSION_WEIGHTS) as (keyof RiskDimensions)[]) {
    const weight = DIMENSION_WEIGHTS[key];
    const raw = dimensions[key];
    total += Math.min(100, Math.max(0, Number.isFinite(raw) ? raw : 0)) * weight;
    weightSum += weight;
  }
  return clampScore(weightSum === 0 ? 0 : total / weightSum);
}

// Tier thresholds (documented Phase 1 choice):
//   LOW    : 0–39
//   MEDIUM : 40–74
//   HIGH   : 75–100
export const LOW_MAX_SCORE = 39;
export const MEDIUM_MIN_SCORE = 40;
export const HIGH_MIN_SCORE = 75;

export function tierFromScore(score: number): RiskLevel {
  if (score >= HIGH_MIN_SCORE) return "HIGH";
  if (score >= MEDIUM_MIN_SCORE) return "MEDIUM";
  return "LOW";
}

const TIER_ORDER: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

export function tierAtLeast(tier: RiskLevel, minimum: RiskLevel): RiskLevel {
  return TIER_ORDER[tier] >= TIER_ORDER[minimum] ? tier : minimum;
}

/**
 * Project-level composite risk score (0–100).
 *
 * Weighted mean of component scores, each component weighted by its score
 * itself (high-risk components dominate the aggregate). Falls back to an
 * equal-weight mean when every component scores 0.
 */
export function computeOverallRiskScore(components: AnalyzedComponent[]): number {
  if (components.length === 0) return 0;

  const weights = components.map((c) => c.riskScore);
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  if (totalWeight === 0) {
    const sum = components.reduce((acc, c) => acc + c.riskScore, 0);
    return clampScore(sum / components.length);
  }

  const weighted = components.reduce((acc, c, i) => acc + c.riskScore * weights[i], 0);
  return clampScore(weighted / totalWeight);
}

/**
 * Project-level tier = the *worst* component tier.
 * A single HIGH-risk component pins the project HIGH (human-gated),
 * regardless of how low the average score looks.
 */
export function overallTier(components: AnalyzedComponent[]): RiskLevel {
  return components.reduce<RiskLevel>((worst, c) => tierAtLeast(worst, c.riskLevel), "LOW");
}
