"use client";

// Handoff Prompt section (all tiers). Shows a governance-signed Markdown prompt
// that any coding agent can consume. HIGH tasks stay locked until a reviewer has
// approved them through the Human Approval Gate; the server enforces that with 409.
//
// Phase P1: prompts are cached on the task. When the server already hands one
// over (`initialPrompt`) this section renders it without any request; otherwise
// it fetches once (the endpoint generates and caches it) and later renders are
// served from the cache.
import React, { useEffect, useState } from "react";
import { Copy, Download, FileText, Lock, ShieldCheck } from "lucide-react";
import { ApiClientError, fetchHandoffPromptApi } from "@/lib/clientApi";
import { handoffFileName } from "@lib/ai/handoffPrompt";
import type { RiskLevel } from "@lib/risk/types";

type Status = "loading" | "ready" | "locked" | "error";

export function HandoffPromptSection({
  taskId,
  riskLevel,
  approvedByHuman,
  initialPrompt,
  generatedAt,
  fetcher,
}: {
  taskId: string;
  riskLevel: RiskLevel;
  approvedByHuman: boolean;
  /** Phase P1: the prompt already persisted on the task (from the database). */
  initialPrompt?: string | null;
  /** Phase P1: when that cached prompt was generated (ISO timestamp). */
  generatedAt?: string | null;
  fetcher?: typeof fetch;
}) {
  const lockedByPolicy = riskLevel === "HIGH" && !approvedByHuman;
  const cached = typeof initialPrompt === "string" && initialPrompt.trim().length > 0 && !lockedByPolicy;
  const [status, setStatus] = useState<Status>(lockedByPolicy ? "locked" : cached ? "ready" : "loading");
  const [prompt, setPrompt] = useState<string | null>(cached ? (initialPrompt as string) : null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
    if (lockedByPolicy) {
      // The server would answer 409; skip the call and show the lock directly.
      setStatus("locked");
      setPrompt(null);
      return;
    }
    if (cached) {
      // Phase P1: already generated and persisted — render it, call nothing.
      setStatus("ready");
      setPrompt(initialPrompt ?? null);
      return;
    }
    let cancelled = false;
    setStatus("loading");
    fetchHandoffPromptApi(taskId, { fetcher })
      .then((payload) => {
        if (cancelled) return;
        setPrompt(payload.prompt);
        setStatus("ready");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPrompt(null);
        if (err instanceof ApiClientError && err.status === 409) {
          setStatus("locked");
        } else {
          setError(err instanceof Error ? err.message : "Could not build the handoff prompt.");
          setStatus("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, riskLevel, approvedByHuman, lockedByPolicy, cached, initialPrompt, fetcher]);

  const canUse = status === "ready" && prompt !== null;

  async function copyPrompt() {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Clipboard is unavailable in this browser. Use Download .md instead.");
    }
  }

  function downloadPrompt() {
    if (!prompt) return;
    const blob = new Blob([prompt], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = handoffFileName({ id: taskId, riskLevel });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  const tierNote =
    riskLevel === "MEDIUM"
      ? "Peer review is required before merge."
      : riskLevel === "LOW"
        ? "Available immediately after analysis."
        : approvedByHuman
          ? "Approved. The prompt includes reviewer controls and the audit hash."
          : null;

  return (
    <section
      aria-label="Handoff Prompt"
      data-testid="handoff-prompt-section"
      data-status={status}
      className={`rounded-xl border p-4 ${
        status === "locked" ? "border-rose-500/30 bg-rose-950/10" : "border-cyan-500/25 bg-[#0b111c]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
          <FileText className="h-3.5 w-3.5" />
          Handoff Prompt
        </h3>
        <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
          <ShieldCheck className="h-3 w-3 text-cyan-400" />
          governance-signed · {riskLevel}
          {status === "ready" && (cached || generatedAt) && (
            <span className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-slate-300">
              cached
            </span>
          )}
        </span>
      </div>

      <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
        A Markdown brief for Claude Code, Cursor, Copilot, or Aider: goal, risk, required controls, acceptance criteria, and
        constraints.
      </p>

      {status === "locked" && (
        <p role="status" className="mt-2 flex items-center gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200">
          <Lock className="h-3.5 w-3.5" />
          Approve first. This HIGH-risk prompt is released only after a security reviewer or admin approves the task.
        </p>
      )}

      {status === "error" && error && (
        <p role="alert" className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}

      {tierNote && status !== "locked" && <p className="mt-2 text-xs text-slate-300">{tierNote}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void copyPrompt()}
          disabled={!canUse}
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-[0_0_18px_rgba(34,211,238,0.2)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none"
        >
          <Copy className="h-3.5 w-3.5" />
          {copied ? "Copied" : "Copy Prompt"}
        </button>
        <button
          type="button"
          onClick={downloadPrompt}
          disabled={!canUse}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-transparent disabled:text-slate-600"
        >
          <Download className="h-3.5 w-3.5" />
          Download .md
        </button>
        {status === "loading" && <span className="text-xs text-slate-500">Building prompt…</span>}
      </div>

      {canUse && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-200">Preview prompt</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#070b12] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
            {prompt}
          </pre>
        </details>
      )}
    </section>
  );
}

export default HandoffPromptSection;
