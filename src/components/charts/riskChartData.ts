// Phase P4: derived data for the Risk Breakdown charts.
//
// The charts used to receive already-aggregated props, so every caller had to
// re-derive counts/scores itself and a single shape mismatch (JSON-string
// dimensions, a numeric-string score, a lowercase tier) silently produced empty
// gauges and zero-length bars. Everything now goes through this module:
//
//   * `parseRiskChartTask` normalizes ONE task (riskLevel, riskScore, dimensions)
//   * `buildRiskChartData` derives the gauge score, the tier counts and the
//     dimension averages for the whole task array
//
// Both accept unknown-ish input on purpose: the same helpers run on Prisma rows
// (`dimensions` JSON), local-registry records and test fixtures.

import { averageRiskDimensions, parseRiskDimensions } from "@lib/risk/dimensions";
import type { RiskDimensions, RiskLevel } from "@lib/risk/types";

export const RISK_TIERS: readonly RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

/** One task as the charts accept it (server view, API row, or test fixture). */
export interface RiskChartTaskInput {
  id?: string | null;
  title?: string | null;
  riskLevel?: unknown;
  riskScore?: unknown;
  /** Only the five dimension keys. */
  dimensions?: unknown;
  /** `StoredTaskDetail` spelling of `dimensions`. */
  riskDimensions?: unknown;
}

export interface ParsedRiskChartTask {
  id: string | null;
  title: string | null;
  riskLevel: RiskLevel | null;
  riskScore: number | null;
  dimensions: RiskDimensions | null;
}

export interface RiskChartData {
  /** Number of tasks the charts describe (0 → the components render an empty state). */
  taskCount: number;
  /** Task count per tier (always present, zeros included). */
  counts: Record<RiskLevel, number>;
  /** Highest task score (the gauge value); 0 when no task carries a score. */
  highestScore: number;
  /** Mean task score, rounded; 0 when no task carries a score. */
  averageScore: number;
  /** Element-wise mean of every task's dimensions; `null` when none has any. */
  dimensions: RiskDimensions | null;
  /** Title of a representative task for the bars' caption. */
  dimensionsTaskTitle: string | null;
  /** How many tasks contributed to `dimensions`. */
  dimensionsTaskCount: number;
}

/** Score → tier, the same boundaries the gauge/legend use. */
export function tierForScore(score: number): RiskLevel {
  if (score >= 70) return "HIGH";
  if (score >= 40) return "MEDIUM";
  return "LOW";
}

function parseScore(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return null;
  return Math.min(100, Math.max(0, Math.round(numeric)));
}

function parseTier(value: unknown): RiskLevel | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return (RISK_TIERS as readonly string[]).includes(upper) ? (upper as RiskLevel) : null;
}

/** Normalizes one task: parses a JSON-string dimension payload, numeric strings, casing. */
export function parseRiskChartTask(task: RiskChartTaskInput): ParsedRiskChartTask {
  const riskScore = parseScore(task.riskScore);
  const riskLevel = parseTier(task.riskLevel) ?? (riskScore === null ? null : tierForScore(riskScore));
  const dimensions = parseRiskDimensions(task.dimensions ?? task.riskDimensions);
  return {
    id: typeof task.id === "string" && task.id ? task.id : null,
    title: typeof task.title === "string" && task.title ? task.title : null,
    riskLevel,
    riskScore,
    dimensions,
  };
}

/** Derives every value the Risk Breakdown panel renders. */
export function buildRiskChartData(tasks: readonly RiskChartTaskInput[]): RiskChartData {
  const parsed = (tasks ?? []).map(parseRiskChartTask);
  const counts: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 0, HIGH: 0 };
  let highestScore = 0;
  let scoreTotal = 0;
  let scored = 0;
  const dimensionSources: RiskDimensions[] = [];
  let dimensionsTaskTitle: string | null = null;
  let dimensionsTaskCount = 0;

  for (const task of parsed) {
    if (task.riskLevel) counts[task.riskLevel] += 1;
    if (task.riskScore !== null) {
      highestScore = Math.max(highestScore, task.riskScore);
      scoreTotal += task.riskScore;
      scored += 1;
    }
    if (task.dimensions) {
      dimensionSources.push(task.dimensions);
      dimensionsTaskCount += 1;
      if (!dimensionsTaskTitle && task.title) dimensionsTaskTitle = task.title;
    }
  }

  return {
    taskCount: parsed.length,
    counts,
    highestScore,
    averageScore: scored > 0 ? Math.round(scoreTotal / scored) : 0,
    dimensions: averageRiskDimensions(dimensionSources),
    dimensionsTaskTitle,
    dimensionsTaskCount,
  };
}
