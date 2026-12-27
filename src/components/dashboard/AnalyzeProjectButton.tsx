"use client";

// Explicit "Analyze" action (Phase P1 dashboard / project detail).
//
// Analysis is user-triggered ONLY: there is no mount effect, no interval and no
// prompt-change listener anywhere in the app. This button is the single entry
// point for (re)analyzing an EXISTING project:
//
//   * PENDING / FAILED → enabled: POST /api/projects/analyze with the project id
//     and the stored requirement prompt; the endpoint persists the tasks and
//     stamps `analyzedAt` / `analysisStatus = ANALYZED`.
//   * ANALYZED         → disabled and labelled "Analyzed on <date>". The server
//     would answer 409 ALREADY_ANALYZED anyway; only an admin sees the
//     force-re-analyze action, which sends `force: true`.
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles, ShieldCheck } from "lucide-react";
import { ApiClientError } from "@/lib/clientApi";

export interface AnalyzeProjectButtonProps {
  projectId: string;
  projectName: string;
  /** The original requirement prompt (the project description when persisted). */
  prompt?: string | null;
  analysisStatus: "PENDING" | "ANALYZED" | "FAILED";
  analyzedAt?: string | null;
  /** Admin-only: allows forcing a re-analysis of an ANALYZED project. */
  isAdmin?: boolean;
  fetcher?: typeof fetch;
  onDone?: (projectId: string) => void;
}

function formatAnalyzedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || iso.startsWith("1970")) return null;
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export function AnalyzeProjectButton({
  projectId,
  projectName,
  prompt,
  analysisStatus,
  analyzedAt,
  isAdmin = false,
  fetcher,
  onDone,
}: AnalyzeProjectButtonProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const analyzedLabel = formatAnalyzedAt(analyzedAt);
  const alreadyAnalyzed = analysisStatus === "ANALYZED";
  const disabled = busy || (alreadyAnalyzed && !isAdmin);

  async function runAnalysis(force: boolean) {
    const requirement = (prompt ?? "").trim();
    if (requirement.length < 8) {
      setError("This project has no saved requirement prompt to analyze. Start a new analysis instead.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const doFetch = fetcher ?? globalThis.fetch;
      const response = await doFetch("/api/projects/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: requirement,
          projectId,
          projectName,
          ...(force ? { force: true } : {}),
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
        throw new ApiClientError(
          payload?.error ?? `Analysis failed (HTTP ${response.status}).`,
          response.status,
          payload?.code,
          payload,
        );
      }
      if (onDone) onDone(projectId);
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runAnalysis(alreadyAnalyzed)}
          disabled={disabled}
          title={
            alreadyAnalyzed
              ? analyzedLabel
                ? `Analyzed on ${analyzedLabel} — analysis never re-runs automatically.`
                : "Already analyzed — analysis never re-runs automatically."
              : "Run the risk analysis for this project."
          }
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-transparent disabled:text-slate-500"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : alreadyAnalyzed ? (
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
          )}
          {busy
            ? "Analyzing…"
            : alreadyAnalyzed
              ? analyzedLabel
                ? `Analyzed on ${analyzedLabel}`
                : "Analyzed"
              : analysisStatus === "FAILED"
                ? "Retry analysis"
                : "Analyze"}
        </button>
        {alreadyAnalyzed && isAdmin && (
          <button
            type="button"
            onClick={() => void runAnalysis(true)}
            disabled={busy}
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
          >
            Force re-analyze (admin)
          </button>
        )}
      </span>
      {error && (
        <span role="alert" className="text-xs text-rose-300">
          {error}
        </span>
      )}
    </span>
  );
}

export default AnalyzeProjectButton;
