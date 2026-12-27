// Risk-dimension parsing/averaging helpers (Phase P4).
//
// The five weighted risk dimensions travel through several layers
// (LLM output → `TaskComponent.dimensions` JSON column → project view →
// charts). The JSON column is nominally an object, but real rows can hold a
// JSON *string* (hand-written seeds, older importers, a driver that returns
// text), and keys can arrive as numeric strings. Everything that reads
// dimensions goes through `parseRiskDimensions` so the Risk Breakdown chart can
// never render empty bars because of a shape mismatch.

import type { ComponentCategory, RiskDimensions } from "./types";

/** The five dimension keys, in display order. */
export const RISK_DIMENSION_KEYS = [
  "dataSensitivity",
  "authAuthzImpact",
  "financialBillingExposure",
  "infraSchemaMutation",
  "externalApiBlastRadius",
] as const;

export type RiskDimensionKey = (typeof RISK_DIMENSION_KEYS)[number];

/**
 * Maps a component's category/domain to the dimension that should carry the
 * full risk score when the LLM returned all-zero dimensions (used by
 * `normalizeRiskDimensions`). Both maps cover the same domains — `category` is
 * the persisted uppercase enum (`ComponentCategory`), `domain` is the LLM's
 * lowercase free-text (kept on the local registry and in-memory records).
 */
const CATEGORY_PRIMARY_DIMENSION: Record<ComponentCategory, RiskDimensionKey> = {
  SECURITY: "authAuthzImpact",
  PAYMENTS: "financialBillingExposure",
  DATA: "dataSensitivity",
  API: "externalApiBlastRadius",
  INFRASTRUCTURE: "infraSchemaMutation",
  UI: "dataSensitivity",
  CRUD: "infraSchemaMutation",
  QUALITY: "infraSchemaMutation",
  GENERAL: "authAuthzImpact",
};

const DOMAIN_PRIMARY_DIMENSION: Record<string, RiskDimensionKey> = {
  security: "authAuthzImpact",
  financial: "financialBillingExposure",
  data: "dataSensitivity",
  infrastructure: "infraSchemaMutation",
  integration: "externalApiBlastRadius",
  api: "externalApiBlastRadius",
  frontend: "dataSensitivity",
  crud: "infraSchemaMutation",
  quality: "infraSchemaMutation",
  general: "authAuthzImpact",
};

/** Secondary dimensions get this fraction of the score when back-filled. */
const SECONDARY_DIMENSION_FACTOR = 0.5;

function clampScore(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return null;
  return Math.min(100, Math.max(0, Math.round(numeric)));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Turns any of object | JSON string | `{ dimensions|values: … }` into the five
 * numeric dimensions. Returns `null` when nothing usable is present, so callers
 * can distinguish "no data" from "all zeros".
 */
export function parseRiskDimensions(value: unknown): RiskDimensions | null {
  let candidate = value;

  // A JSON string is parsed (twice at most: `"\"{\\\"…\\\"}\""` is not a thing
  // we produce, but a nested `{values: "…"}` is).
  for (let depth = 0; depth < 2 && typeof candidate === "string"; depth += 1) {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  const record = asRecord(candidate);
  if (!record) return null;

  // Some writers nest the payload under a known key.
  const nested = asRecord(record.dimensions) ?? asRecord(record.values) ?? asRecord(record.riskDimensions);
  const source = nested ?? record;

  const parsed: Partial<RiskDimensions> = {};
  let found = 0;
  for (const key of RISK_DIMENSION_KEYS) {
    const score = clampScore(source[key]);
    if (score === null) continue;
    parsed[key] = score;
    found += 1;
  }
  if (found === 0) return null;

  // A partially-populated record still renders: missing dimensions read 0.
  for (const key of RISK_DIMENSION_KEYS) parsed[key] ??= 0;
  return parsed as RiskDimensions;
}

/** True when every dimension is present (used to skip partial records when averaging). */
export function isCompleteRiskDimensions(dimensions: RiskDimensions | null): dimensions is RiskDimensions {
  return dimensions !== null;
}

/** Element-wise average of several dimension records (rounded), or `null`. */
export function averageRiskDimensions(values: readonly (RiskDimensions | null | undefined)[]): RiskDimensions | null {
  const usable = values.filter((value): value is RiskDimensions => Boolean(value));
  if (usable.length === 0) return null;
  const average = {} as RiskDimensions;
  for (const key of RISK_DIMENSION_KEYS) {
    const total = usable.reduce((sum, value) => sum + (Number.isFinite(value[key]) ? value[key] : 0), 0);
    average[key] = Math.round(total / usable.length);
  }
  return average;
}

/**
 * True when every dimension is zero — the signature of an LLM that copied the
 * schema example's `0` placeholders verbatim instead of scoring the component.
 * The policy engine still pins the tier (so task cards show HIGH/MEDIUM), but
 * these all-zero dimensions render as empty bars.
 */
export function isZeroRiskDimensions(dimensions: RiskDimensions | null | undefined): boolean {
  if (!dimensions) return true;
  return (
    dimensions.dataSensitivity === 0 &&
    dimensions.authAuthzImpact === 0 &&
    dimensions.financialBillingExposure === 0 &&
    dimensions.infraSchemaMutation === 0 &&
    dimensions.externalApiBlastRadius === 0
  );
}

function resolvePrimaryDimension(hint?: { category?: ComponentCategory | null; domain?: string | null } | null): RiskDimensionKey {
  const category = hint?.category;
  if (category && CATEGORY_PRIMARY_DIMENSION[category]) return CATEGORY_PRIMARY_DIMENSION[category];
  const domain = hint?.domain?.trim().toLowerCase();
  if (domain && DOMAIN_PRIMARY_DIMENSION[domain]) return DOMAIN_PRIMARY_DIMENSION[domain];
  return "authAuthzImpact";
}

/**
 * Ensures the five dimension bars never render empty (all 0%) when the
 * component carries a real risk score.
 *
 * The LLM decomposition prompt's JSON example shows every dimension as `0`,
 * and cheaper models (e.g. DeepSeek) copy those placeholders verbatim. The
 * policy engine then pins the score/tier deterministically (auth → HIGH 80+,
 * payments → HIGH, etc.) so the task card shows the correct risk level, but the
 * raw dimensions stay at 0 and the "Risk breakdown" bars render empty.
 *
 * When the dimensions are null or all-zero AND a non-zero `fallbackScore` is
 * available, this derives them from that score: the primary dimension for the
 * component's category/domain carries the full score, the rest carry half —
 * enough to fill every bar with a meaningful percentage that reflects the
 * actual risk. Non-zero LLM dimensions are always preserved unchanged.
 *
 * Called both in the analysis pipeline (so good dimensions are persisted for
 * new analyses) and at project-read time in `buildRecord` (so existing
 * projects with all-zero stored dimensions display filled bars too).
 */
export function normalizeRiskDimensions(
  dimensions: RiskDimensions | null | undefined,
  fallbackScore: number,
  hint?: { category?: ComponentCategory | null; domain?: string | null } | null,
): RiskDimensions | null {
  if (dimensions && !isZeroRiskDimensions(dimensions)) return dimensions;

  const score = Math.min(100, Math.max(0, Math.round(fallbackScore)));
  // A zero score leaves null dimensions alone (nothing to derive); the chart
  // layer then renders its explicit "no dimensions" empty state.
  if (score === 0) return dimensions ?? null;

  const primary = resolvePrimaryDimension(hint);
  const secondary = Math.round(score * SECONDARY_DIMENSION_FACTOR);
  return {
    dataSensitivity: primary === "dataSensitivity" ? score : secondary,
    authAuthzImpact: primary === "authAuthzImpact" ? score : secondary,
    financialBillingExposure: primary === "financialBillingExposure" ? score : secondary,
    infraSchemaMutation: primary === "infraSchemaMutation" ? score : secondary,
    externalApiBlastRadius: primary === "externalApiBlastRadius" ? score : secondary,
  };
}
