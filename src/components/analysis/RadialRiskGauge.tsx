"use client";

// Animated Radial Risk Gauge (`src/components/analysis/RadialRiskGauge.tsx`)
//
// Phase 4 Deliverable 5 (spec 05): Framer Motion animated SVG radial gauge
// smoothly reflecting the overall 0–100 project risk score & worst tier.

import React from "react";
import { motion } from "framer-motion";
import type { RiskLevel } from "@lib/risk/types";

export interface RadialRiskGaugeProps {
  score: number; // 0 - 100
  tier: RiskLevel;
}

export function RadialRiskGauge({ score, tier }: RadialRiskGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const strokeColor =
    tier === "HIGH" ? "#fb7185" : tier === "MEDIUM" ? "#fbbf24" : "#34d399";

  return (
    <div className="flex items-center gap-3">
      <div className="relative h-16 w-16 shrink-0">
        <svg viewBox="0 0 64 64" className="h-16 w-16 -rotate-90">
          <circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke="#1e293b"
            strokeWidth="5"
          />
          <motion.circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            initial={false}
            animate={{ strokeDashoffset: dashOffset, stroke: strokeColor }}
            transition={{ type: "spring", stiffness: 90, damping: 18 }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-base font-bold text-white">{clamped}</span>
          <span className="font-mono text-[9px] text-slate-400">/100</span>
        </div>
      </div>
      <div>
        <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Project Risk
        </div>
        <div
          className={`mt-0.5 inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
            tier === "HIGH"
              ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
              : tier === "MEDIUM"
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
          }`}
        >
          {tier} OVERALL
        </div>
      </div>
    </div>
  );
}

export default RadialRiskGauge;
