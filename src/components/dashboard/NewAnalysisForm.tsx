"use client";

// `/dashboard/new` analysis flow (Phase 7). Reuses the existing analyze
// endpoint/UI plumbing (`analyzeProjectStream` — SSE with JSON fallback);
// the endpoint persists the result as a Project owned by the signed-in user
// and returns its id, and this form redirects to the project detail page.
// No project id is sent by the client, so every run creates a new project.
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Rocket, Sparkles } from "lucide-react";
import { analyzeProjectStream } from "@/lib/clientApi";
import type { PipelineStage } from "@lib/risk/types";

const PROMPT_PRESETS: ReadonlyArray<{ label: string; prompt: string }> = [
  {
    label: "Auth + Payments + Workspace",
    prompt:
      "Build a project management application with user authentication, team management, task management, and payment integration.",
  },
  {
    label: "Low-Risk UI & CRUD Only",
    prompt:
      "Build a responsive frontend UI dashboard with reusable component cards and standard task management CRUD operations.",
  },
  {
    label: "Stripe Webhook + RBAC + Encryption",
    prompt:
      "Add Stripe billing webhook verification, RBAC admin authorization, and AES encryption key rotation with external API rate limiting.",
  },
];

export function NewAnalysisForm({
  fetcher,
  onAnalyzed,
}: {
  fetcher?: typeof fetch;
  onAnalyzed?: (projectId: string) => void;
}) {
  const router = useRouter();
  const [projectName, setProjectName] = useState("");
  const [prompt, setPrompt] = useState(PROMPT_PRESETS[0].prompt);
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = prompt.trim();
    if (trimmed.length < 8) {
      setError("Describe the project in at least 8 characters so it can be decomposed into tasks.");
      return;
    }
    setBusy(true);
    setError(null);
    setStages([]);
    try {
      const { result } = await analyzeProjectStream(
        { prompt: trimmed, ...(projectName.trim() ? { projectName: projectName.trim() } : {}) },
        {
          fetcher,
          onStage: (stage) => setStages((prev) => [...prev, stage]),
        },
      );
      const projectId = result.projectId;
      if (!projectId) throw new Error("Analysis finished without a project id — the result was not saved.");
      if (onAnalyzed) onAnalyzed(projectId);
      else router.push(`/dashboard/projects/${encodeURIComponent(projectId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5" data-testid="new-analysis-form">
      <div>
        <label htmlFor="new-project-name" className="text-xs font-medium text-slate-300">
          Project name <span className="text-slate-500">(optional — defaults from the prompt)</span>
        </label>
        <input
          id="new-project-name"
          value={projectName}
          onChange={(event) => setProjectName(event.target.value)}
          maxLength={200}
          placeholder="e.g. Billing portal with RBAC"
          className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b111c] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-400"
        />
      </div>

      <div>
        <span className="text-xs font-medium text-slate-300">Requirement prompt</span>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {PROMPT_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => setPrompt(preset.prompt)}
              className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
            >
              {preset.label}
            </button>
          ))}
        </div>
        <textarea
          aria-label="Requirement prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={5}
          maxLength={20_000}
          className="mt-2 w-full rounded-lg border border-slate-700 bg-[#0b111c] px-3 py-2 text-sm leading-relaxed text-slate-100 outline-none focus:border-cyan-400"
        />
        <p className="mt-1 text-[11px] text-slate-500">
          The risk engine decomposes this into tasks, scores each one, and saves the result as your project.
        </p>
      </div>

      {stages.length > 0 && (
        <ol aria-label="Analysis stages" className="space-y-1 rounded-lg border border-slate-800 bg-[#0b111c] p-3">
          {stages.map((stage, index) => (
            <li key={`${stage.name}-${stage.status}-${index}`} className="flex items-center gap-2 text-xs">
              <span className={stage.status === "completed" ? "text-emerald-300" : stage.status === "failed" ? "text-rose-300" : "text-cyan-300"}>
                {stage.status}
              </span>
              <span className="font-mono text-slate-200">{stage.name}</span>
              <span className="text-slate-500">{stage.message}</span>
            </li>
          ))}
        </ol>
      )}

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Rocket className="h-4 w-4" aria-hidden />}
        {busy ? "Analyzing…" : "Analyze & save project"}
      </button>
      <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
        <Sparkles className="h-3.5 w-3.5 text-cyan-400" aria-hidden />
        After analysis you land on the project page with risk tiers, approval actions, and handoff prompts.
      </p>
    </form>
  );
}

export default NewAnalysisForm;
