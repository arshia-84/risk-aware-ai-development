"use client";

// Human Approval Gate Drawer (`src/components/governance/ApprovalDrawer.tsx`)
//
// Phase 4 Deliverable 3:
// Replaces the old inline 3-card approval gate with an interactive slide-over
// drawer/panel wired directly to:
//   - POST /api/tasks/[id]/approve
//   - POST /api/tasks/[id]/reject
//   - GET  /api/projects/[id]/audit  (chain-verified status & recent entries)
//
// Displays threat summary, quantitative blast radius + 5 dimensions, mitigation
// checkboxes, reviewer rationale, RBAC acting-identity selector, and real
// SHA-256 chain verification status from the audit endpoint.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Link2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import {
  ApiClientError,
  describeGateError,
  fetchProjectAuditApi,
  submitGateDecisionApi,
} from "@/lib/clientApi";
import type { ActorRole, AuditReportClient, DashboardTask } from "@/types/ui";

export interface ReviewerIdentityOption {
  role: ActorRole;
  email: string;
  label: string;
}

export const DEFAULT_REVIEWER_IDENTITIES: readonly ReviewerIdentityOption[] = [
  {
    role: "security_reviewer",
    email: "reviewer@example.com",
    label: "Security Reviewer (reviewer@example.com)",
  },
  { role: "admin", email: "admin@example.com", label: "Admin (admin@example.com)" },
  {
    role: "developer",
    email: "developer@example.com",
    label: "Developer (developer@example.com) — RBAC 403",
  },
] as const;

export interface ApprovalDecisionEvent {
  taskId: string;
  decision: "APPROVED" | "REJECTED";
  entryId: string;
  entryHash: string;
  chainVerified: boolean;
  warnings: string[];
}

export interface ApprovalDrawerProps {
  open: boolean;
  task: DashboardTask | null;
  onClose: () => void;
  actorRole: ActorRole;
  actorEmail: string;
  onActorRoleChange?: (role: ActorRole, email: string) => void;
  /** Phase 6: true when the acting identity comes from a real session (read-only display). */
  identityLocked?: boolean;
  /** Phase 6: show the dev-only identity selector (ignored when `identityLocked`). */
  showDevSelector?: boolean;
  auditReport: AuditReportClient | null;
  auditLoading?: boolean;
  auditError?: string | null;
  onAuditUpdated?: (report: AuditReportClient | null, error: string | null) => void;
  onRefreshAudit?: () => Promise<void> | void;
  onDecisionRecorded?: (event: ApprovalDecisionEvent) => void;
  fetcher?: typeof fetch;
}

const MIN_RATIONALE_CHARS = 5;

function truncateHash(hash: string | undefined | null): string {
  if (!hash) return "none";
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-4)}`;
}

export function ApprovalDrawer({
  open,
  task,
  onClose,
  actorRole,
  actorEmail,
  onActorRoleChange,
  identityLocked = false,
  showDevSelector = true,
  auditReport,
  auditLoading = false,
  auditError = null,
  onAuditUpdated,
  onRefreshAudit,
  onDecisionRecorded,
  fetcher,
}: ApprovalDrawerProps) {
  const [selectedMitigations, setSelectedMitigations] = useState<string[]>([]);
  const [rationale, setRationale] = useState(
    "Reviewed threat summary, blast radius, and required security controls.",
  );
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineSuccess, setInlineSuccess] = useState<{
    decision: "APPROVED" | "REJECTED";
    entryId: string;
    entryHash: string;
    chainVerified: boolean;
    warnings: string[];
  } | null>(null);

  // Reset local form feedback whenever the active task changes or drawer re-opens.
  const taskId = task?.id;
  useEffect(() => {
    if (!taskId) return;
    setSelectedMitigations([]);
    setRationale("Reviewed threat summary, blast radius, and required security controls.");
    setInlineError(null);
    setInlineSuccess(null);
  }, [taskId, open]);

  // Close on Escape key.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const toggleMitigation = useCallback((mitigation: string) => {
    setSelectedMitigations((prev) =>
      prev.includes(mitigation) ? prev.filter((item) => item !== mitigation) : [...prev, mitigation],
    );
  }, []);

  const handleRefreshAudit = useCallback(async () => {
    if (onRefreshAudit) {
      await onRefreshAudit();
      return;
    }
    if (!task) return;
    try {
      const report = await fetchProjectAuditApi(
        task.projectId,
        { role: actorRole, email: actorEmail },
        { fetcher },
      );
      onAuditUpdated?.(report, null);
    } catch (error) {
      const message =
        error instanceof ApiClientError
          ? `${error.code ? `${error.code}: ` : ""}${error.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      onAuditUpdated?.(null, message);
    }
  }, [onRefreshAudit, task, actorRole, actorEmail, fetcher, onAuditUpdated]);

  const handleDecision = useCallback(
    async (decision: "approve" | "reject") => {
      if (!task || submitting) return;
      setInlineError(null);
      setInlineSuccess(null);

      const trimmedRationale = rationale.trim();
      if (trimmedRationale.length < MIN_RATIONALE_CHARS) {
        setInlineError(`Rationale must be at least ${MIN_RATIONALE_CHARS} characters.`);
        return;
      }
      if (decision === "approve" && selectedMitigations.length === 0) {
        setInlineError("Acknowledge at least one recommended security mitigation before approving.");
        return;
      }

      setSubmitting(decision);
      try {
        const response = await submitGateDecisionApi(
          task.id,
          decision,
          { selectedMitigations, rationale: trimmedRationale },
          { role: actorRole, email: actorEmail },
          { fetcher },
        );
        const entryHash = response.entry?.entryHash ?? "";
        const entryId = response.entry?.id ?? "";
        const chainVerified = response.chain?.verified === true;
        const warnings = response.sideEffects?.warnings ?? [];

        setInlineSuccess({
          decision: response.decision,
          entryId,
          entryHash,
          chainVerified,
          warnings,
        });

        onDecisionRecorded?.({
          taskId: task.id,
          decision: response.decision,
          entryId,
          entryHash,
          chainVerified,
          warnings,
        });

        // Refresh the audit endpoint so chain-verified status reflects the new entry.
        try {
          const updatedReport = await fetchProjectAuditApi(
            task.projectId,
            { role: actorRole, email: actorEmail },
            { fetcher },
          );
          onAuditUpdated?.(updatedReport, null);
        } catch (auditErr) {
          const msg =
            auditErr instanceof ApiClientError
              ? `${auditErr.code ? `${auditErr.code}: ` : ""}${auditErr.message}`
              : auditErr instanceof Error
                ? auditErr.message
                : String(auditErr);
          onAuditUpdated?.(null, msg);
        }
      } catch (error) {
        setInlineError(describeGateError(error, actorRole));
      } finally {
        setSubmitting(null);
      }
    },
    [
      task,
      submitting,
      rationale,
      selectedMitigations,
      actorRole,
      actorEmail,
      fetcher,
      onDecisionRecorded,
      onAuditUpdated,
    ],
  );

  const taskAuditEntries = useMemo(() => {
    if (!auditReport || !task) return [];
    return auditReport.entries.filter((entry) => entry.taskId === task.id).slice().reverse();
  }, [auditReport, task]);

  const canApprove =
    Boolean(task) &&
    selectedMitigations.length > 0 &&
    rationale.trim().length >= MIN_RATIONALE_CHARS &&
    !submitting &&
    task?.status !== "REJECTED" &&
    task?.status !== "COMPLETED";

  const canReject =
    Boolean(task) &&
    rationale.trim().length >= MIN_RATIONALE_CHARS &&
    !submitting &&
    task?.status !== "REJECTED" &&
    task?.status !== "COMPLETED";

  return (
    <AnimatePresence>
      {open && task && (
        <div className="fixed inset-0 z-50 flex justify-end" role="presentation">
          {/* Backdrop */}
          <motion.div
            data-testid="approval-drawer-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm"
          />

          {/* Drawer Panel */}
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label="Human Approval Gate Drawer"
            data-testid="approval-drawer"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 340, damping: 34 }}
            className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-[#080d16] shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 bg-slate-900/80 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
                    <Lock className="h-3 w-3" />
                    HUMAN APPROVAL GATE
                  </span>
                  <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {task.riskLevel} · {task.riskScore}/100
                  </span>
                </div>
                <h2 className="mt-1.5 truncate text-base font-semibold text-white">{task.title}</h2>
                <p className="font-mono text-[11px] text-slate-400">
                  Task ID: {task.id} · Project: {task.projectId}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close approval drawer"
                className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 transition hover:border-slate-600 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Content */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {/* Acting Reviewer Selector */}
              {/* Acting identity: the signed-in session (Phase 6), the dev-only selector, or a sign-in prompt. */}
              <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3" data-testid="drawer-identity">
                {identityLocked ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                      <UserCheck className="h-3.5 w-3.5 text-cyan-400" />
                      <span>
                        Signed in as <span className="font-mono text-slate-100">{actorEmail}</span> ·{" "}
                        <span className="font-mono text-cyan-300">{actorRole}</span>
                      </span>
                    </div>
                    {actorRole === "developer" && (
                      <p
                        role="note"
                        className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-200"
                      >
                        Insufficient role: developers cannot approve or reject gated tasks. Ask a security reviewer or admin.
                      </p>
                    )}
                  </>
                ) : showDevSelector ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                        <UserCheck className="h-3.5 w-3.5 text-cyan-400" />
                        <label htmlFor="drawer-actor-role">Acting Reviewer Identity (dev only)</label>
                      </div>
                      <select
                        id="drawer-actor-role"
                        aria-label="Acting Reviewer Identity"
                        value={actorRole}
                        onChange={(e) => {
                          const next = DEFAULT_REVIEWER_IDENTITIES.find((i) => i.role === e.target.value);
                          onActorRoleChange?.(e.target.value as ActorRole, next?.email ?? actorEmail);
                        }}
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/60"
                      >
                        {DEFAULT_REVIEWER_IDENTITIES.map((identity) => (
                          <option key={identity.role} value={identity.role}>
                            {identity.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      Development identity headers sent to{" "}
                      <span className="font-mono text-slate-300">POST /api/tasks/{task.id}/approve|reject</span>. The server
                      enforces the role (developer → 403).
                    </p>
                    {actorRole === "developer" && (
                      <p
                        role="note"
                        className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-200"
                      >
                        Insufficient role: developers cannot approve or reject gated tasks. Ask a security reviewer or admin.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                    <UserCheck className="h-3.5 w-3.5 text-cyan-400" />
                    <span>
                      Not signed in. Approval requires a security reviewer or admin session.{" "}
                      <a href="/login?callbackUrl=%2Fdemo" className="font-medium text-cyan-300 underline-offset-2 hover:underline">
                        Sign in
                      </a>
                    </span>
                  </p>
                )}
              </div>

              {/* 1. Threat Summary */}
              <section
                aria-label="Threat Summary"
                className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0b111c] p-3.5"
              >
                <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-300">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Threat Summary
                </div>
                <p className="leading-relaxed text-slate-200">{task.whyRisky}</p>

                <div className="rounded-md border border-slate-800/90 bg-[#070b12] p-2.5">
                  <div className="mb-1 flex items-center gap-1.5 font-mono text-[10px] uppercase text-amber-300">
                    <AlertTriangle className="h-3 w-3" />
                    Potential Failure Modes & Consequences
                  </div>
                  <p className="leading-relaxed text-slate-300">{task.whatCouldGoWrong}</p>
                  {task.potentialConsequences.length > 0 && (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                      {task.potentialConsequences.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {task.policyOverride && (
                  <div className="rounded-md border border-rose-500/30 bg-rose-950/25 px-2.5 py-2 font-mono text-[11px] text-rose-200">
                    {task.policyOverride}
                  </div>
                )}
              </section>

              {/* 2. Blast Radius */}
              <section
                aria-label="Blast Radius"
                className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0b111c] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    <Link2 className="h-3.5 w-3.5" />
                    Blast Radius
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-amber-200">
                    {task.blastRadiusScore}/100
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-400 to-rose-500 transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(0, task.blastRadiusScore))}%` }}
                  />
                </div>

                <p className="leading-relaxed text-slate-300">{task.blastRadius}</p>

                {task.affectedLayers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {task.affectedLayers.map((layer) => (
                      <span
                        key={layer}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300"
                      >
                        {layer}
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5 pt-1 sm:grid-cols-3">
                  {[
                    ["Auth / AuthZ", task.riskDimensions.authAuthzImpact],
                    ["Data Sensitivity", task.riskDimensions.dataSensitivity],
                    ["Financial / Billing", task.riskDimensions.financialBillingExposure],
                    ["Infra / Schema", task.riskDimensions.infraSchemaMutation],
                    ["External API", task.riskDimensions.externalApiBlastRadius],
                  ].map(([label, score]) => (
                    <div key={String(label)} className="rounded border border-slate-800 bg-[#070b12] px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">{label}</div>
                      <div className="font-mono text-xs font-semibold text-slate-100">{score}/100</div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 3. Mitigation Checkboxes */}
              <section
                aria-label="Required Security Mitigations"
                className="space-y-2 rounded-lg border border-slate-800 bg-[#0b111c] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Mitigation Controls
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {selectedMitigations.length} of {task.recommendedMitigations.length} acknowledged (min 1 to approve)
                  </span>
                </div>

                <div className="space-y-1.5">
                  {task.recommendedMitigations.map((mitigation) => {
                    const checked = selectedMitigations.includes(mitigation);
                    return (
                      <label
                        key={mitigation}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition ${
                          checked
                            ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-100"
                            : "border-slate-800 bg-[#070b12] text-slate-300 hover:border-slate-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMitigation(mitigation)}
                          aria-label={mitigation}
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-emerald-400"
                        />
                        <span className="leading-snug">{mitigation}</span>
                      </label>
                    );
                  })}
                </div>
              </section>

              {/* 4. Reviewer Rationale */}
              <section
                aria-label="Reviewer Rationale"
                className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0b111c] p-3.5"
              >
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="approval-drawer-rationale"
                    className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300"
                  >
                    Reviewer Rationale (written to audit ledger)
                  </label>
                  <span className="font-mono text-[10px] text-slate-500">
                    {rationale.trim().length} chars (min {MIN_RATIONALE_CHARS})
                  </span>
                </div>
                <textarea
                  id="approval-drawer-rationale"
                  aria-label="Reviewer Rationale"
                  rows={3}
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  placeholder="Explain why this HIGH-risk component is approved with controls or rejected..."
                  className="w-full resize-none rounded-md border border-slate-700 bg-[#070b12] px-2.5 py-2 text-xs text-slate-100 outline-none transition focus:border-cyan-500/60"
                />
              </section>

              {/* Inline Feedback */}
              {inlineError && (
                <div
                  role="alert"
                  data-testid="drawer-error-alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-rose-200"
                >
                  {inlineError}
                </div>
              )}

              {inlineSuccess && (
                <div
                  role="status"
                  data-testid="drawer-success-banner"
                  className={`space-y-1 rounded-lg border px-3 py-2.5 ${
                    inlineSuccess.decision === "APPROVED"
                      ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                      : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {inlineSuccess.decision === "APPROVED" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-400" />
                    )}
                    <span>
                      Decision recorded: {inlineSuccess.decision} · Chain{" "}
                      {inlineSuccess.chainVerified ? "VERIFIED" : "BROKEN"}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-300">
                    Audit #{inlineSuccess.entryId} · sha256 {truncateHash(inlineSuccess.entryHash)}
                  </div>
                  {inlineSuccess.warnings.map((warning, i) => (
                    <div key={i} className="font-mono text-[10px] text-amber-300">
                      Note: {warning}
                    </div>
                  ))}
                </div>
              )}

              {/* 5. Audit Ledger Chain-Verified Status (from GET /api/projects/[id]/audit) */}
              <section
                aria-label="Audit Chain Verification"
                data-testid="drawer-audit-status"
                className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0b111c] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                    <FileCheck2 className="h-3.5 w-3.5" />
                    Audit Ledger Chain Status
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRefreshAudit()}
                    disabled={auditLoading}
                    aria-label="Refresh audit chain status"
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300 transition hover:border-cyan-500/50 hover:text-white disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${auditLoading ? "animate-spin" : ""}`} />
                    Refresh
                  </button>
                </div>

                {auditError ? (
                  <div className="rounded-md border border-amber-500/35 bg-amber-950/20 px-2.5 py-2 text-[11px] text-amber-200">
                    Audit endpoint notice: {auditError}
                  </div>
                ) : auditReport ? (
                  <div className="space-y-2">
                    <div
                      data-testid="audit-chain-badge"
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 ${
                        auditReport.chain.verified
                          ? "border-emerald-500/35 bg-emerald-950/25 text-emerald-200"
                          : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        {auditReport.chain.verified ? (
                          <ShieldCheck className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <ShieldAlert className="h-4 w-4 text-rose-400" />
                        )}
                        <span>
                          {auditReport.chain.verified
                            ? "Chain Verified (SHA-256)"
                            : `Chain Integrity Failure (${auditReport.chain.break?.reason ?? "broken"})`}
                        </span>
                      </div>
                      <span className="font-mono text-[10px]">
                        {auditReport.chain.checked} entry(ies) · head {truncateHash(auditReport.chain.headHash)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-slate-400">
                      <span>
                        Store: {auditReport.store.kind} ({auditReport.store.durable ? "durable" : "ephemeral"})
                      </span>
                      <span>
                        Global chain: {auditReport.chain.globalChain.verified ? "valid" : "broken"}
                      </span>
                    </div>

                    {taskAuditEntries.length > 0 ? (
                      <div className="space-y-1.5 pt-1">
                        <div className="font-mono text-[10px] uppercase text-slate-400">
                          Decisions recorded for this task
                        </div>
                        {taskAuditEntries.slice(0, 4).map((entry) => (
                          <div
                            key={entry.id}
                            className="rounded border border-slate-800 bg-[#070b12] p-2 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  entry.decision === "APPROVED"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                                }`}
                              >
                                {entry.decision}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                {entry.actorEmail} ({entry.role}) · {truncateHash(entry.entryHash)}
                              </span>
                            </div>
                            <p className="mt-1 text-slate-300">{entry.rationale}</p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">
                        No approval decisions recorded for this task yet.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Audit ledger not loaded yet. Click Refresh to query{" "}
                    <span className="font-mono">GET /api/projects/{task.projectId}/audit</span>.
                  </p>
                )}
              </section>
            </div>

            {/* Footer Action Bar */}
            <div className="border-t border-slate-800 bg-slate-900/90 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleDecision("approve")}
                  disabled={!canApprove}
                  title={
                    selectedMitigations.length === 0
                      ? "Acknowledge at least one recommended mitigation to enable approval"
                      : rationale.trim().length < MIN_RATIONALE_CHARS
                        ? `Enter at least ${MIN_RATIONALE_CHARS} characters of rationale`
                        : undefined
                  }
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {submitting === "approve" ? "Recording Approval…" : "Approve & Unlock"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDecision("reject")}
                  disabled={!canReject}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <XCircle className="h-4 w-4" />
                  {submitting === "reject" ? "Recording Rejection…" : "Reject Task"}
                </button>
              </div>
              <p className="mt-1.5 text-center font-mono text-[10px] text-slate-500">
                POST /api/tasks/{task.id}/approve | reject · SHA-256 hash-chained ledger
              </p>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export default ApprovalDrawer;
