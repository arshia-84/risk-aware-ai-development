// Phase P3: lightweight SVG donut for LOW/MEDIUM/HIGH task counts.
// Accessible: role="img" with a summary aria-label, plus a visible legend
// (the text fallback) listing every tier count.

import React from "react";
import type { RiskLevel } from "@lib/risk/types";

export const RISK_COLORS: Record<RiskLevel, string> = {
  LOW: "#38bdf8",
  MEDIUM: "#f59e0b",
  HIGH: "#f43f5e",
};

const LEVELS: RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

export interface RiskDistributionChartProps {
  counts: Partial<Record<RiskLevel, number>>;
  /** Accessible chart title, e.g. "Risk distribution for Payments App". */
  title: string;
  size?: number;
}

export function RiskDistributionChart({ counts, title, size = 120 }: RiskDistributionChartProps) {
  const entries = LEVELS.map((level) => ({ level, count: Math.max(0, counts[level] ?? 0) }));
  const total = entries.reduce((sum, e) => sum + e.count, 0);
  const summary = entries.map((e) => `${e.level}: ${e.count}`).join(", ");

  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = entries
    .filter((e) => e.count > 0)
    .map((e) => {
      const fraction = total > 0 ? e.count / total : 0;
      const dash = fraction * circumference;
      const segment = (
        <circle
          key={e.level}
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          stroke={RISK_COLORS[e.level]}
          strokeWidth="13"
          strokeDasharray={`${Math.max(0, dash - 1.5)} ${circumference - dash + 1.5}`}
          strokeDashoffset={-offset}
          transform="rotate(-90 50 50)"
        />
      );
      offset += dash;
      return segment;
    });

  return (
    <figure className="flex items-center gap-4" data-testid="risk-distribution-chart">
      <svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        role="img"
        aria-label={`${title}: ${summary}`}
        className="shrink-0"
      >
        <title>{`${title}: ${summary}`}</title>
        <circle cx="50" cy="50" r={radius} fill="none" stroke="rgba(148,197,255,0.12)" strokeWidth="13" />
        {total > 0 ? segments : null}
        <text x="50" y="48" textAnchor="middle" className="fill-slate-100" fontSize="17" fontWeight="700">
          {total}
        </text>
        <text x="50" y="62" textAnchor="middle" className="fill-slate-400" fontSize="8.5">
          tasks
        </text>
      </svg>
      <figcaption>
        <span className="sr-only">{`${title}: ${summary}`}</span>
        <ul className="space-y-1 text-xs" aria-label={`${title} legend`}>
          {entries.map((e) => (
            <li key={e.level} className="flex items-center gap-2 text-slate-300">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: RISK_COLORS[e.level] }}
              />
              <span className="font-medium">{e.level}</span>
              <span className="text-slate-400">
                {e.count} {e.count === 1 ? "task" : "tasks"}
              </span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

export default RiskDistributionChart;
