// Risk Policy Engine — deterministic overrides (spec 02).
//
// LLM scores are *never* trusted blindly:
//   - Any task touching payments / auth tokens / RBAC (or encryption, oauth,
//     sessions, Stripe/billing, PCI) is pinned to HIGH with a minimum score of 80.
//   - Tasks mentioning SQL/migrations/permissions/rate-limits/validation/webhooks
//     are forced to at least MEDIUM.
// These rules are intentionally keyword-based (no LLM, no network) so they are
// fast, deterministic, and unit-testable.

import type { RiskLevel } from "./types";
import { clampScore, MEDIUM_MIN_SCORE, tierFromScore, tierAtLeast } from "./scoring";

/** Pinned HIGH patterns — spec 02 keyword list (with plurals/stems for auth/payment). */
export const HIGH_RISK_PATTERN =
  /\bauth\w*\b|\boauth\w*\b|\bjwt\w*\b|\bsession\w*\b|\btoken\w*\b|\bstripe\w*\b|\bbilling\w*\b|\bpayment\w*\b|\brbac\w*\b|\brole-based access control\b|\bencrypt\w*\b/i;

/** Forced ≥ MEDIUM patterns — spec 02 keyword list. */
export const MEDIUM_RISK_PATTERN =
  /\bsql\w*\b|\bmigration\w*\b|\bpermission\w*\b|\brate-limit\w*\b|\bvalidat\w*\b|\bwebhook\w*\b/i;

/** Policy-pinned minimum score for HIGH-risk tasks (spec 02). */
export const HIGH_PIN_MIN_SCORE = 80;

export interface PolicyInput {
  /** Free-text sources to match against. */
  title: string;
  domain?: string;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  recommendedAction?: string;
  affectedLayers?: string[];
}

export interface PolicyResult {
  /** Final, policy-adjusted risk score (0–100). */
  riskScore: number;
  /** Final, policy-adjusted tier. */
  riskLevel: RiskLevel;
  /** True when a HIGH pattern matched and the tier was pinned. */
  pinnedHigh: boolean;
  /** The matched HIGH patterns (lowercased). */
  matchedHigh: string[];
  /** The matched MEDIUM patterns (lowercased). */
  matchedMedium: string[];
  /** Human-readable reason for the override (null = no policy action). */
  reason: string | null;
}

function collectMatches(text: string, pattern: RegExp): string[] {
  const matches = text.match(new RegExp(pattern.source, "gi")) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase()))).sort();
}

/** Build the full text blob used for keyword matching. */
export function policyText(input: PolicyInput): string {
  return [
    input.title,
    input.domain ?? "",
    input.whyRisky ?? "",
    input.whatCouldGoWrong ?? "",
    input.recommendedAction ?? "",
    ...(input.affectedLayers ?? []),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Apply deterministic policy overrides to a component's computed score.
 *
 * Never lowers a tier: HIGH stays HIGH, MEDIUM stays at least MEDIUM.
 * Called after the weighted score is computed, before the component is stored.
 */
export function applyPolicyOverrides(input: PolicyInput, computedScore: number): PolicyResult {
  const text = policyText(input);
  const matchedHigh = collectMatches(text, HIGH_RISK_PATTERN);
  const matchedMedium = collectMatches(text, MEDIUM_RISK_PATTERN);

  // Case 1: HIGH-risk pattern matched — pin HIGH regardless of LLM score.
  if (matchedHigh.length > 0) {
    const riskScore = Math.max(clampScore(computedScore), HIGH_PIN_MIN_SCORE);
    return {
      riskScore,
      riskLevel: "HIGH",
      pinnedHigh: true,
      matchedHigh,
      matchedMedium,
      reason: `Policy override: matched HIGH-risk pattern(s) [${matchedHigh.join(", ")}] — pinned HIGH (min ${HIGH_PIN_MIN_SCORE}) regardless of computed score ${clampScore(computedScore)}`,
    };
  }

  // Case 2: MEDIUM-risk pattern matched — at least MEDIUM.
  if (matchedMedium.length > 0) {
    const rawScore = clampScore(computedScore);
    const riskScore = Math.max(rawScore, MEDIUM_MIN_SCORE);
    const riskLevel = tierAtLeast(tierFromScore(riskScore), "MEDIUM");
    return {
      riskScore,
      riskLevel,
      pinnedHigh: false,
      matchedHigh,
      matchedMedium,
      reason: `Policy override: matched MEDIUM-risk pattern(s) [${matchedMedium.join(", ")}] — pinned at least MEDIUM (min ${MEDIUM_MIN_SCORE})`,
    };
  }

  // Case 3: no pattern — keep the computed tier.
  const riskScore = clampScore(computedScore);
  return {
    riskScore,
    riskLevel: tierFromScore(riskScore),
    pinnedHigh: false,
    matchedHigh: [],
    matchedMedium: [],
    reason: null,
  };
}
