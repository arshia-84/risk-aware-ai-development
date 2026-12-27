// Phase P3: five-dimension risk breakdown as accessible horizontal bars.
// Each bar is a progressbar with an aria-valuetext; the numeric value is also
// printed next to every label (text fallback).

import React from "react";
import type { RiskDimensions } from "@lib/risk/types";

export const RISK_DIMENSION_LABELS: Array<[keyof RiskDimensions, string]> = [
  ["dataSensitivity", "Data sensitivity"],
  ["authAuthzImpact", "Auth/AuthZ impact"],
  ["financialBillingExposure", "Financial/Billing"],
  ["infraSchemaMutation", "Infra/Schema"],
  ["externalApiBlastRadius", "External API"],
];

export function RiskDimensionBars({
  dimensions,
  title,
}: {
  dimensions: RiskDimensions;
  /** e.g. "Risk breakdown for Authentication". */
  title: string;
}) {
  return (
    <div data-testid="risk-dimension-bars">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">{title}</p>
      <dl className="mt-2 space-y-2" aria-label={title}>
        {RISK_DIMENSION_LABELS.map(([key, label]) => {
          const value = Math.min(100, Math.max(0, Math.round(dimensions[key] ?? 0)));
          const color = value >= 70 ? "#fb7185" : value >= 40 ? "#f59e0b" : "#38bdf8";
          return (
            <div key={key} className="grid grid-cols-[7.5rem_1fr_2.5rem] items-center gap-2 text-xs">
              <dt className="text-slate-400">{label}</dt>
              <dd>
                <div
                  role="progressbar"
                  aria-label={`${label}: ${value} out of 100`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={value}
                  className="h-2 overflow-hidden rounded-full bg-white/10"
                >
                  <div className="h-full rounded-full" style={{ width: `${value}%`, backgroundColor: color }} />
                </div>
              </dd>
              <dd className="text-right font-medium text-slate-200">
                {value}
                <span className="text-slate-500">/100</span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

export default RiskDimensionBars;
