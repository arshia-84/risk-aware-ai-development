"use client";

// Governance Audit Ledger Drawer (`src/components/governance/AuditLedgerDrawer.tsx`)
//
// Displays the live chronological audit trail fetched from
// `GET /api/projects/[id]/audit`, including SHA-256 chain verification status,
// store provenance, and real JSON/CSV compliance exports.

import React, { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Download,
  FileJson,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type { AuditReportClient } from "@/types/ui";

export interface AuditLedgerDrawerProps {
  open: boolean;
  projectId: string;
  onClose: () => void;
  auditReport: AuditReportClient | null;
  auditLoading: boolean;
  auditError: string | null;
  onRefresh: () => void;
  onExportJson: () => void;
  onExportCsv: () => void;
}

export function AuditLedgerDrawer({
  open,
  projectId,
  onClose,
  auditReport,
  auditLoading,
  auditError,
  onRefresh,
  onExportJson,
  onExportCsv,
}: AuditLedgerDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end" role="presentation">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm"
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label="Governance Audit Ledger Drawer"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 340, damping: 34 }}
            className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-[#080d16] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 bg-slate-900/80 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-white">Governance Audit Ledger</h2>
                <p className="font-mono text-[11px] text-slate-400">
                  GET /api/projects/{projectId}/audit · SHA-256 hash-chained
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close audit ledger drawer"
                className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 transition hover:border-slate-600 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={auditLoading}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-500/50 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${auditLoading ? "animate-spin" : ""}`} />
                  Refresh Ledger
                </button>
                <button
                  type="button"
                  onClick={onExportJson}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
                >
                  <FileJson className="h-3.5 w-3.5 text-cyan-400" />
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={onExportCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  Export CSV
                </button>
              </div>

              {auditError ? (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/25 p-3 text-amber-200">
                  {auditError}
                </div>
              ) : auditReport ? (
                <>
                  <div
                    className={`rounded-lg border p-3 ${
                      auditReport.chain.verified
                        ? "border-emerald-500/35 bg-emerald-950/25 text-emerald-200"
                        : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      {auditReport.chain.verified ? (
                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-rose-400" />
                      )}
                      <span>
                        {auditReport.chain.verified
                          ? "Cryptographic Hash Chain Verified"
                          : `Chain Tampering Detected (${auditReport.chain.break?.reason})`}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-0.5 font-mono text-[10px] text-slate-300">
                      <div>Algorithm: {auditReport.chain.algorithm} · Checked entries: {auditReport.chain.checked}</div>
                      <div className="break-all">Head hash: {auditReport.chain.headHash}</div>
                      <div>Store: {auditReport.store.description}</div>
                    </div>
                  </div>

                  {auditReport.entries.length === 0 ? (
                    <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-4 text-center text-slate-400">
                      No approval decisions recorded yet for <span className="font-mono text-slate-200">{projectId}</span>.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {[...auditReport.entries].reverse().map((entry) => (
                        <div
                          key={entry.id}
                          className="rounded-lg border border-slate-800 bg-[#0b111c] p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  entry.decision === "APPROVED"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                                }`}
                              >
                                {entry.decision}
                              </span>
                              <span className="font-semibold text-white">
                                {entry.riskSnapshot.taskTitle || entry.taskId}
                              </span>
                            </div>
                            <span className="font-mono text-[10px] text-slate-500">
                              {new Date(entry.createdAt).toLocaleString()}
                            </span>
                          </div>

                          <p className="mt-1.5 text-slate-300">{entry.rationale}</p>

                          {entry.selectedMitigations.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {entry.selectedMitigations.map((m) => (
                                <span
                                  key={m}
                                  className="rounded border border-emerald-500/25 bg-emerald-950/25 px-1.5 py-0.5 text-[10px] text-emerald-200"
                                >
                                  {m}
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="mt-2 space-y-0.5 border-t border-slate-800/80 pt-2 font-mono text-[10px] text-slate-400">
                            <div>
                              Reviewer: {entry.actorEmail} ({entry.role}) · Task: {entry.taskId}
                            </div>
                            <div className="truncate">
                              prev: {entry.prevHash.slice(0, 16)}… → hash: {entry.entryHash.slice(0, 16)}…
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-slate-400">Loading audit ledger…</p>
              )}
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export default AuditLedgerDrawer;
