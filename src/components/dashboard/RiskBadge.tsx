// Shared risk/status badges for the Phase 7 dashboard (blue/cyan + red theme
// matching the existing workspace UI).
import React from "react";
import { Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import type { RiskLevel } from "@lib/risk/types";

const RISK_STYLES: Record<RiskLevel, string> = {
  LOW: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  MEDIUM: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  HIGH: "bg-rose-500/10 text-rose-300 border-rose-500/30",
};

export function RiskBadge({ level, score }: { level: RiskLevel; score?: number }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${RISK_STYLES[level]}`}
    >
      {level === "LOW" && <ShieldCheck className="h-3 w-3" aria-hidden />}
      {level === "MEDIUM" && <Shield className="h-3 w-3" aria-hidden />}
      {level === "HIGH" && <ShieldAlert className="h-3 w-3" aria-hidden />}
      {level} RISK{score !== undefined ? ` · ${score}/100` : ""}
    </span>
  );
}

const STATUS_STYLES: Record<string, string> = {
  PENDING: "text-slate-300 bg-slate-800/80 border-slate-700",
  BLOCKED_APPROVAL: "text-rose-300 bg-rose-950/60 border-rose-500/35",
  APPROVED: "text-emerald-300 bg-emerald-950/50 border-emerald-500/35",
  REJECTED: "text-rose-300 bg-rose-950/60 border-rose-500/35",
  ACTIVE: "text-cyan-300 bg-cyan-950/50 border-cyan-500/30",
  EMPTY: "text-slate-400 bg-slate-800/80 border-slate-700",
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: "Pending",
  BLOCKED_APPROVAL: "Blocked — approval gate",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  ACTIVE: "Active",
  EMPTY: "No tasks yet",
};

export function StatusPill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
        STATUS_STYLES[status] ?? STATUS_STYLES.PENDING
      }`}
    >
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

// Phase P1: analysis lifecycle badge (PENDING | ANALYZED | FAILED). Distinct
// from `StatusPill`, which reflects the approval/review state derived from the
// project's tasks.
const ANALYSIS_STYLES: Record<string, string> = {
  PENDING: "text-amber-300 bg-amber-950/40 border-amber-500/35",
  ANALYZED: "text-emerald-300 bg-emerald-950/40 border-emerald-500/35",
  FAILED: "text-rose-300 bg-rose-950/50 border-rose-500/35",
};

const ANALYSIS_LABELS: Record<string, string> = {
  PENDING: "Draft",
  ANALYZED: "Analyzed",
  FAILED: "Analysis failed",
};

export function AnalysisStatusPill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
        ANALYSIS_STYLES[status] ?? ANALYSIS_STYLES.PENDING
      }`}
    >
      {ANALYSIS_LABELS[status] ?? status}
    </span>
  );
}
