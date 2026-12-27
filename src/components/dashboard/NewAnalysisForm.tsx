"use client";

// `/dashboard/new` analysis flow (Phase 7 + P2 + P3): a 3-step form —
//   1. Project (name + requirement prompt, no preset shortcuts)
//   2. Security reviewer (handle approvals myself / request another reviewer)
//   3. Review & analyze (summary + explicit Analyze button)
// Analysis runs ONLY from the step-3 button (`analyzeProjectStream` — SSE
// with JSON fallback); the endpoint persists a Project owned by the
// signed-in user and returns its id, then the reviewer ask (if any) is sent
// and the form redirects to the project detail page. No project id is sent
// by the client, so every run creates a new project.
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, Loader2, Rocket } from "lucide-react";
import { analyzeProjectStream, createReviewerRequestApi } from "@/lib/clientApi";
import type { PipelineStage } from "@lib/risk/types";
import { SecurityReviewerFields, type ReviewerChoice } from "./SecurityReviewerFields";

const STEPS = [
  { id: "project", label: "Project" },
  { id: "reviewer", label: "Security reviewer" },
  { id: "review", label: "Review & analyze" },
] as const;

type StepId = (typeof STEPS)[number]["id"];

const inputClass =
  "mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b111c] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-400";

export function NewAnalysisForm({
  fetcher,
  onAnalyzed,
  canSelfReview = false,
  currentUsername = null,
}: {
  fetcher?: typeof fetch;
  onAnalyzed?: (projectId: string) => void;
  /** True when the signed-in user may pick "I will handle approvals myself" (any project owner). */
  canSelfReview?: boolean;
  /** Phase P2: signed-in user's own `@username` (used for the self option). */
  currentUsername?: string | null;
}) {
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const [step, setStep] = useState<StepId>("project");
  const [projectName, setProjectName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Phase P2: untouched = no request now (can be sent later from the project
  // page). Picking "Request another reviewer" makes the username required.
  const [reviewerChoice, setReviewerChoice] = useState<ReviewerChoice>("later");
  const [reviewerUsername, setReviewerUsername] = useState("");
  const [reviewerMessage, setReviewerMessage] = useState("");

  const stepIndex = STEPS.findIndex((s) => s.id === step);

  function targetReviewer(): string {
    return reviewerChoice === "request"
      ? reviewerUsername.trim().replace(/^@/, "")
      : reviewerChoice === "self"
        ? (currentUsername ?? "").trim().replace(/^@/, "")
        : "";
  }

  function validateStep(current: StepId): boolean {
    if (current === "project") {
      if (prompt.trim().length < 8) {
        setError("Describe the project in at least 8 characters so it can be decomposed into tasks.");
        return false;
      }
    }
    if (current === "reviewer") {
      const target = targetReviewer();
      if (reviewerChoice === "request" && !target) {
        setError("Enter the security reviewer's username, or choose a different option.");
        return false;
      }
      if (reviewerChoice === "self" && !target) {
        setError("Your account has no username, so you cannot self-designate. Request another reviewer instead.");
        return false;
      }
    }
    setError(null);
    return true;
  }

  function goNext() {
    if (!validateStep(step)) return;
    if (step === "project") setStep("reviewer");
    else if (step === "reviewer") setStep("review");
  }

  function goBack() {
    setError(null);
    if (step === "review") setStep("reviewer");
    else if (step === "reviewer") setStep("project");
  }

  async function handleAnalyze() {
    if (busy) return;
    const trimmed = prompt.trim();
    if (trimmed.length < 8) {
      setStep("project");
      setError("Describe the project in at least 8 characters so it can be decomposed into tasks.");
      return;
    }
    const target = targetReviewer();
    if (reviewerChoice === "request" && !target) {
      setStep("reviewer");
      setError("Enter the security reviewer's username, or choose a different option.");
      return;
    }
    if (reviewerChoice === "self" && !target) {
      setStep("reviewer");
      setError("Your account has no username, so you cannot self-designate. Request another reviewer instead.");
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
      // The project now exists, so the reviewer ask can be sent. A failed ask
      // never loses the saved project — surface it and stay, so the user can
      // retry the request from the project page.
      if (target) {
        try {
          await createReviewerRequestApi(
            projectId,
            {
              reviewerUsername: target,
              ...(reviewerChoice === "request" && reviewerMessage.trim() ? { message: reviewerMessage.trim() } : {}),
            },
            { fetcher },
          );
        } catch (err) {
          setError(
            `Project analyzed and saved, but the reviewer request could not be sent: ${
              err instanceof Error ? err.message : "unknown error"
            } You can send it again from the project page.`,
          );
          setBusy(false);
          return;
        }
      }
      if (onAnalyzed) onAnalyzed(projectId);
      else router.push(`/dashboard/projects/${encodeURIComponent(projectId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
      setBusy(false);
    }
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (step === "review") void handleAnalyze();
    else goNext();
  }

  const completedStages = stages.filter((s) => s.status === "completed").length;
  const progressPercent =
    stages.length === 0 ? 0 : Math.round((completedStages / stages.length) * 100);

  // No AnimatePresence/exit: panels swap instantly and only the entering
  // panel animates — this keeps step changes reliable in every environment.
  const panelMotion = reduceMotion
    ? {}
    : {
        initial: { opacity: 0, x: 16 },
        animate: { opacity: 1, x: 0 },
        transition: { duration: 0.22 },
      };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" data-testid="new-analysis-form">
      <ol aria-label="New analysis steps" className="flex flex-wrap items-center gap-2">
        {STEPS.map((s, index) => {
          const isCurrent = s.id === step;
          const isDone = index < stepIndex;
          return (
            <li key={s.id} className="flex items-center gap-2">
              <span
                aria-current={isCurrent ? "step" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                  isCurrent
                    ? "border-sky-400/50 bg-sky-500/15 text-sky-200"
                    : isDone
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                      : "border-slate-700 text-slate-400"
                }`}
              >
                <span aria-hidden="true">{isDone ? "✓" : index + 1}</span>
                {s.label}
              </span>
              {index < STEPS.length - 1 && <span aria-hidden="true" className="h-px w-4 bg-slate-700" />}
            </li>
          );
        })}
      </ol>

        {step === "project" && (
          <motion.div key="project" {...panelMotion} className="space-y-5">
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
                className={inputClass}
              />
            </div>

            <div>
              <label htmlFor="new-analysis-prompt" className="text-xs font-medium text-slate-300">
                Requirement prompt
              </label>
              <textarea
                id="new-analysis-prompt"
                aria-label="Requirement prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                rows={6}
                maxLength={20_000}
                placeholder="Describe what you want to build — the features, integrations, and data involved. The risk engine decomposes it into tasks and scores each one."
                className={inputClass}
              />
              <p className="mt-1 text-[11px] text-slate-500">
                {prompt.trim().length < 8
                  ? "At least 8 characters are needed before continuing."
                  : "The risk engine decomposes this into tasks, scores each one, and saves the result as your project."}
              </p>
            </div>
          </motion.div>
        )}

        {step === "reviewer" && (
          <motion.div key="reviewer" {...panelMotion}>
            <SecurityReviewerFields
              idPrefix="new-analysis-reviewer"
              choice={reviewerChoice}
              onChoiceChange={(choice) => {
                setReviewerChoice(choice);
                setError(null);
              }}
              username={reviewerUsername}
              onUsernameChange={setReviewerUsername}
              message={reviewerMessage}
              onMessageChange={setReviewerMessage}
              canSelfReview={canSelfReview}
              currentUsername={currentUsername}
            />
            <p className="mt-3 text-[11px] text-slate-500">
              You can also decide later from the project page — leaving this step untouched sends no request now.
            </p>
          </motion.div>
        )}

        {step === "review" && (
          <motion.div key="review" {...panelMotion} className="space-y-4">
            <dl className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">Project</dt>
                <dd className="mt-0.5 text-slate-200">{projectName.trim() || "Named from the prompt at analysis time"}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">Requirement</dt>
                <dd className="mt-0.5 line-clamp-3 text-slate-300">{prompt.trim()}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">Security reviewer</dt>
                <dd className="mt-0.5 text-slate-200">
                  {reviewerChoice === "self"
                    ? `You (${currentUsername ? `@${currentUsername}` : "signed-in reviewer"}) will handle approvals`
                    : reviewerChoice === "request"
                      ? `Request to @${targetReviewer()}${reviewerMessage.trim() ? ` — “${reviewerMessage.trim()}”` : ""}`
                      : "No request now (can be sent later from the project page)"}
                </dd>
              </div>
            </dl>
          </motion.div>
        )}
      {stages.length > 0 && (
        <div className="space-y-2" aria-live="polite">
          <div
            role="progressbar"
            aria-label="Analysis progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            className="h-1.5 overflow-hidden rounded-full bg-white/10"
          >
            <div className="h-full bg-sky-400 transition-all duration-300" style={{ width: `${progressPercent}%` }} />
          </div>
          <ol aria-label="Analysis stages" className="space-y-1 rounded-lg border border-slate-800 bg-[#0b111c] p-3">
            {stages.map((stage, index) => (
              <li key={`${stage.name}-${stage.status}-${index}`} className="flex items-center gap-2 text-xs">
                <span className={stage.status === "completed" ? "text-emerald-300" : stage.status === "failed" ? "text-rose-300" : "text-sky-300"}>
                  {stage.status}
                </span>
                <span className="font-mono text-slate-200">{stage.name}</span>
                <span className="text-slate-500">{stage.message}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {step !== "project" && (
          <button
            type="button"
            onClick={goBack}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-sky-400/40 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back
          </button>
        )}
        {step !== "review" ? (
          <button
            type="submit"
            className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-glow transition hover:bg-sky-400"
          >
            Continue
            <ArrowRight className="h-4 w-4" aria-hidden />
          </button>
        ) : (
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-glow transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Rocket className="h-4 w-4" aria-hidden />}
            {busy ? "Analyzing…" : "Analyze & save project"}
          </button>
        )}
      </div>
      <p className="text-[11px] text-slate-500">
        Nothing is analyzed until the final button is pressed. After analysis you land on the project page with
        risk tiers, approval actions, and handoff prompts.
      </p>
    </form>
  );
}

export default NewAnalysisForm;
