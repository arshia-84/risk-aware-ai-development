"use client";

// Per-task Human Approval Gate controls for the project detail page
// (Phase 7). Only `security_reviewer`/`admin` sessions see enabled actions;
// the server re-checks the role, the acknowledged mitigations, and the
// rationale (POST /api/tasks/[id]/approve|reject) — this UI is a convenience
// layer over the real gate, including the handoff unlock that follows a
// successful approval.
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Lock, XCircle } from "lucide-react";
import { describeGateError, submitGateDecisionApi } from "@/lib/clientApi";
import type { ActorRole } from "@/types/ui";

export interface ProjectApprovalControlsProps {
  taskId: string;
  riskLevel: "MEDIUM" | "HIGH";
  recommendedMitigations: string[];
  canDecide: boolean;
  actorEmail: string;
  actorRole: ActorRole;
  latestDecision?: "APPROVED" | "REJECTED";
  fetcher?: typeof fetch;
  onRecorded?: (decision: "APPROVED" | "REJECTED") => void;
}

const DEFAULT_RATIONALE = "Reviewed threat summary, blast radius, and required security controls.";

export function ProjectApprovalControls({
  taskId,
  riskLevel,
  recommendedMitigations,
  canDecide,
  actorEmail,
  actorRole,
  latestDecision,
  fetcher,
  onRecorded,
}: ProjectApprovalControlsProps) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [rationale, setRationale] = useState(DEFAULT_RATIONALE);
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function toggle(mitigation: string) {
    setSelected((prev) => (prev.includes(mitigation) ? prev.filter((m) => m !== mitigation) : [...prev, mitigation]));
  }

  async function decide(decision: "approve" | "reject") {
    if (submitting) return;
    setError(null);
    setSuccess(null);
    if (rationale.trim().length < 5) {
      setError("Rationale must be at least 5 characters.");
      return;
    }
    if (decision === "approve" && selected.length === 0) {
      setError("Acknowledge at least one recommended security mitigation before approving.");
      return;
    }
    setSubmitting(decision);
    try {
      const response = await submitGateDecisionApi(
        taskId,
        decision,
        { selectedMitigations: selected, rationale: rationale.trim() },
        { email: actorEmail, role: actorRole },
        { fetcher },
      );
      setSuccess(
        decision === "approve"
          ? `Approved. Audit entry ${response.entry.id} recorded (chain verified: ${response.chain.verified}).`
          : `Rejected. Audit entry ${response.entry.id} recorded (chain verified: ${response.chain.verified}).`,
      );
      if (onRecorded) onRecorded(response.decision);
      else router.refresh();
    } catch (err) {
      setError(describeGateError(err, actorRole));
    } finally {
      setSubmitting(null);
    }
  }

  if (!canDecide) {
    return (
      <p className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-xs text-slate-400">
        <Lock className="h-3.5 w-3.5 text-rose-300" aria-hidden />
        Approval requires a security reviewer or admin session. Your role ({actorRole}) can view this {riskLevel}-risk
        task but cannot decide on it.
      </p>
    );
  }

  return (
    <div className="rounded-lg border border-rose-500/25 bg-rose-950/10 p-3" data-testid="project-approval-controls">
      <p className="text-xs font-semibold text-rose-200">
        Human approval gate {latestDecision ? `· latest decision: ${latestDecision}` : ""}
      </p>
      <fieldset className="mt-2">
        <legend className="text-[11px] text-slate-400">
          Acknowledge mitigations (required to approve)
        </legend>
        <div className="mt-1.5 space-y-1.5">
          {recommendedMitigations.map((mitigation) => (
            <label key={mitigation} className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={selected.includes(mitigation)}
                onChange={() => toggle(mitigation)}
                className="mt-0.5 accent-cyan-400"
              />
              {mitigation}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 block text-[11px] text-slate-400" htmlFor={`rationale-${taskId}`}>
        Rationale (recorded in the audit ledger)
      </label>
      <textarea
        id={`rationale-${taskId}`}
        value={rationale}
        onChange={(event) => setRationale(event.target.value)}
        rows={2}
        className="mt-1 w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-cyan-400"
      />
      {error && (
        <p role="alert" className="mt-2 text-xs text-rose-300">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> {success}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => void decide("approve")}
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
          {submitting === "approve" ? "Approving…" : "Approve task"}
        </button>
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => void decide("reject")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <XCircle className="h-3.5 w-3.5" aria-hidden />
          {submitting === "reject" ? "Rejecting…" : "Reject task"}
        </button>
      </div>
    </div>
  );
}

export default ProjectApprovalControls;
