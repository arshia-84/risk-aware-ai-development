// Risk-dimension parsing/averaging helpers (Phase P4).
//
// The five weighted risk dimensions travel through several layers
// (LLM output → `TaskComponent.dimensions` JSON column → project view →
// charts). The JSON column is nominally an object, but real rows can hold a
// JSON *string* (hand-written seeds, older importers, a driver that returns
// text), and keys can arrive as numeric strings. Everything that reads
// dimensions goes through `parseRiskDimensions` so the Risk Breakdown chart can
// never render empty bars because of a shape mismatch.

import type { RiskDimensions } from "./types";

/** The five dimension keys, in display order. */
export const RISK_DIMENSION_KEYS = [
  "dataSensitivity",
  "authAuthzImpact",
  "financialBillingExposure",
  "infraSchemaMutation",
  "externalApiBlastRadius",
] as const;

export type RiskDimensionKey = (typeof RISK_DIMENSION_KEYS)[number];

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
