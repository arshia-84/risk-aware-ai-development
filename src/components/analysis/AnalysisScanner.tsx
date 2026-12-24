"use client";

// Framer Motion Analysis Scanner (`src/components/analysis/AnalysisScanner.tsx`)
//
// Phase 4 Deliverable 5 (spec 05):
// Live animated analysis scanner reacting in real time to SSE `stage` events
// (parse -> decompose -> score -> policy -> aggregate) from `POST /api/projects/analyze`.

import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Activity, CheckCircle2, Loader2, Radio, WifiOff } from "lucide-react";
import type { PipelineStage } from "@lib/risk/types";

export const PIPELINE_STAGE_ORDER: ReadonlyArray<{
  key: PipelineStage["name"];
  label: string;
  description: string;
}> = [
  { key: "parse", label: "Parse", description: "Validating natural-language PRD" },
  { key: "decompose", label: "Decompose", description: "Extracting atomic engineering components" },
  { key: "score", label: "Score", description: "Evaluating 5 weighted risk dimensions" },
  { key: "policy", label: "Policy Gate", description: "Enforcing deterministic HIGH/MEDIUM overrides" },
  { key: "aggregate", label: "Aggregate", description: "Computing project risk score & blast radius" },
];

export interface AnalysisScannerProps {
  analyzing: boolean;
  stages: PipelineStage[];
  transport: "sse" | "json-fallback" | null;
  progress: number;
  source?: "llm" | "fallback" | null;
  requestId?: string | null;
}

export function AnalysisScanner({
  analyzing,
  stages,
  transport,
  progress,
  source,
  requestId,
}: AnalysisScannerProps) {
  const latestMessage =
    [...stages].reverse().find((s) => s.status === "started" || s.status === "failed")?.message ??
    (analyzing ? "Connecting to risk analysis pipeline..." : "Analysis complete.");

  const stageStatusFor = (name: PipelineStage["name"]): "idle" | "running" | "completed" | "failed" => {
    const entries = stages.filter((s) => s.name === name);
    if (entries.length === 0) return "idle";
    if (entries.some((s) => s.status === "failed")) return "failed";
    if (entries.some((s) => s.status === "completed")) return "completed";
    if (entries.some((s) => s.status === "started")) return "running";
    return "idle";
  };

  return (
    <AnimatePresence>
      {(analyzing || stages.length > 0) && (
        <motion.div
          initial={{ opacity: 0, height: 0, y: -6 }}
          animate={{ opacity: 1, height: "auto", y: 0 }}
          exit={{ opacity: 0, height: 0, y: -6 }}
          transition={{ duration: 0.25 }}
          className="relative mt-4 overflow-hidden rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3.5"
        >
          {/* Animated scanning laser beam while analyzing */}
          {analyzing && (
            <motion.div
              aria-hidden="true"
              initial={{ x: "-30%" }}
              animate={{ x: "130%" }}
              transition={{ repeat: Infinity, duration: 1.4, ease: "linear" }}
              className="pointer-events-none absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-cyan-400/20 to-transparent"
            />
          )}

          <div className="relative z-10 mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono text-cyan-200">
              {analyzing ? (
                <motion.span
                  animate={{ rotate: 360 }}
                  transition={{ repeat: Infinity, duration: 1.4, ease: "linear" }}
                >
                  <Activity className="h-3.5 w-3.5 text-cyan-400" />
                </motion.span>
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span>{latestMessage}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              {transport === "sse" ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                  <Radio className="h-2.5 w-2.5 animate-pulse" />
                  SSE STREAM
                </span>
              ) : transport === "json-fallback" ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-amber-200">
                  <WifiOff className="h-2.5 w-2.5" />
                  JSON FALLBACK
                </span>
              ) : null}
              {!analyzing && source && (
                <span className="rounded border border-slate-700 bg-slate-900/90 px-2 py-0.5 text-slate-300">
                  engine: {source}
                </span>
              )}
              <span className="text-cyan-300">{progress}%</span>
            </div>
          </div>

          {/* Animated Progress Bar */}
          <div className="relative z-10 h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
            <motion.div
              initial={false}
              animate={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
              transition={{ type: "spring", stiffness: 120, damping: 22 }}
              className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-emerald-400"
            />
          </div>

          {/* Live Stage Pills */}
          <div className="relative z-10 mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
            {PIPELINE_STAGE_ORDER.map((item) => {
              const status = stageStatusFor(item.key);
              return (
                <motion.div
                  key={item.key}
                  layout
                  animate={{
                    scale: status === "running" ? 1.02 : 1,
                  }}
                  transition={{ duration: 0.18 }}
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[10px] ${
                    status === "completed"
                      ? "border-emerald-500/35 bg-emerald-950/30 text-emerald-200"
                      : status === "running"
                        ? "border-cyan-400/50 bg-cyan-500/20 text-cyan-100"
                        : status === "failed"
                          ? "border-rose-500/40 bg-rose-950/30 text-rose-200"
                          : "border-slate-800 bg-slate-950/60 text-slate-500"
                  }`}
                >
                  {status === "completed" ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                  ) : status === "running" ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-600" />
                  )}
                  <span className="truncate">{item.label}</span>
                </motion.div>
              );
            })}
          </div>

          {!analyzing && requestId && (
            <div className="relative z-10 mt-2 font-mono text-[10px] text-slate-500">
              Request ID: {requestId}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default AnalysisScanner;
