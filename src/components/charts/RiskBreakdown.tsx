"use client";

// Phase P4: the project "Risk Breakdown" panel — gauge + LOW/MEDIUM/HIGH
// distribution + the five dimension bars, all derived from ONE task array.
//
// Why a single component: the P3 charts were fed separately-aggregated props, so
// a shape mismatch anywhere upstream (JSON-string `dimensions`, a numeric-string
// score, a lowercase tier, tasks not yet loaded) rendered a blank chart. Here the
// tasks are parsed/normalized inside the component (`buildRiskChartData`, memoized
// on the tasks reference) and an explicit empty state is rendered instead of an
// empty SVG. Derived values are recomputed whenever the tasks array changes, so
// the charts re-render as soon as the data lands.

import React, { useMemo } from "react";
import { RiskDimensionBars } from "./RiskDimensionBars";
import { RiskDistributionChart } from "./RiskDistributionChart";
import { RiskGauge } from "./RiskGauge";
import { buildRiskChartData, type RiskChartTaskInput } from "./riskChartData";

export interface RiskBreakdownProps {
  /** Tasks of the project (server view rows, API rows, or fixtures). */
  tasks: readonly RiskChartTaskInput[];
  /** Project name, used in the accessible chart titles. */
  projectName?: string;
  /** Message shown when there are no tasks yet. */
  emptyMessage?: string;
}

export function RiskBreakdown({
  tasks,
  projectName,
  emptyMessage = "No tasks yet — run analysis to populate the risk breakdown.",
}: RiskBreakdownProps) {
  // Memoized on the array reference: recomputed when the tasks change (and once
  // on mount), never read from an undefined field.
  const data = useMemo(() => buildRiskChartData(tasks ?? []), [tasks]);

  if (data.taskCount === 0) {
    return (
      <section aria-label="Risk overview" className="glass-card border-dashed p-6" data-testid="risk-breakdown">
        <h2 className="text-sm font-semibold text-white">Risk Breakdown</h2>
        <p className="mt-2 text-sm text-slate-400" data-testid="risk-breakdown-empty">
          {emptyMessage}
        </p>
      </section>
    );
  }

  const title = projectName ? `Risk distribution for ${projectName}` : "Risk distribution";
  const highestTier = data.highestScore > 0 ? ` (${data.highestScore}/100)` : "";
  const barsCaption =
    data.dimensionsTaskCount > 1
      ? `Average risk breakdown across ${data.dimensionsTaskCount} tasks`
      : `Risk breakdown for ${data.dimensionsTaskTitle ?? projectName ?? "this task"}`;

  return (
    <section
      aria-label="Risk overview"
      className="glass-card space-y-6 p-5"
      data-testid="risk-breakdown"
    >
      <h2 className="text-sm font-semibold text-white">Risk Breakdown</h2>

      <div className="grid gap-6 sm:grid-cols-[auto_1fr] sm:items-center">
        <RiskGauge score={data.highestScore} label="Highest task risk" />
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">Risk distribution</h3>
          <div className="mt-3">
            <RiskDistributionChart counts={data.counts} title={title} size={128} />
          </div>
          <p className="mt-3 text-xs text-slate-500" data-testid="risk-breakdown-summary">
            {data.taskCount} {data.taskCount === 1 ? "task" : "tasks"} · highest risk{highestTier} · average{" "}
            {data.averageScore}/100
          </p>
        </div>
      </div>

      {data.dimensions ? (
        <RiskDimensionBars dimensions={data.dimensions} title={barsCaption} />
      ) : (
        <p className="text-xs text-slate-500" data-testid="risk-breakdown-no-dimensions">
          No risk-dimension scores were stored for these tasks yet.
        </p>
      )}
    </section>
  );
}

export default RiskBreakdown;
