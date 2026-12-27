// Analysis pipeline — orchestrates decompose → score → policy → aggregate.
// Decomposition is LLM-generated (lib/risk/llm.ts; the deterministic mock
// exists only in tests). Scoring and policy overrides are ALWAYS computed
// deterministically here, after the LLM returns: payment/auth/RBAC-shaped
// components are pinned HIGH by `applyPolicyOverrides` regardless of the
// dimensions the model produced. `onStage` is used by the SSE endpoint to
// stream progress events.

import type { AnalyzedComponent, AnalysisResult, PipelineStage } from "./types";
import { computeComponentScore, overallTier, computeOverallRiskScore } from "./scoring";
import { normalizeRiskDimensions } from "./dimensions";
import { applyPolicyOverrides } from "./policyEngine";
import { decomposePrompt } from "./llm";

export type StageCallback = (stage: PipelineStage) => void;

export async function runAnalysis(
  prompt: string,
  options: { onStage?: StageCallback } = {},
): Promise<AnalysisResult> {
  const { onStage } = options;
  const stages: PipelineStage[] = [];

  const emit = (name: PipelineStage["name"], status: PipelineStage["status"], message: string) => {
    const stage: PipelineStage = { name, status, message };
    stages.push(stage);
    onStage?.(stage);
  };

  const requestId = crypto.randomUUID();

  // Stage 1 — parse.
  emit("parse", "started", "Parsing requirement prompt");
  const trimmed = prompt.trim();
  if (trimmed.length < 8) {
    emit("parse", "failed", "Prompt is too short to analyze");
    throw new Error("Prompt must be at least 8 characters long");
  }
  emit("parse", "completed", `Requirement parsed (${trimmed.length} chars)`);

  // Stage 2 — decompose.
  emit("decompose", "started", "Decomposing into atomic components");
  const { components: raw, source } = await decomposePrompt(trimmed);
  emit("decompose", "completed", `Decomposed into ${raw.length} component(s) via ${source}`);

  // Stage 3 — score + Stage 4 — policy (both are per-component).
  emit("score", "started", "Scoring 5 weighted dimensions");
  const scored = raw.map((c) => {
    const score = computeComponentScore(c.riskDimensions);
    const policy = applyPolicyOverrides(
      {
        title: c.title,
        domain: c.domain,
        whyRisky: c.whyRisky,
        whatCouldGoWrong: c.whatCouldGoWrong,
        recommendedAction: c.recommendedAction,
        affectedLayers: c.affectedLayers,
      },
      score,
    );
    const finalScore = policy.riskScore;
    // Back-fill all-zero dimensions (an LLM that copied the schema example's
    // `0` placeholders) from the final policy-adjusted score + domain, so the
    // persisted "Risk breakdown" bars are never empty. Non-zero LLM
    // dimensions are preserved unchanged (normalizeRiskDimensions is a no-op
    // when the dimensions already carry real values).
    const riskDimensions = normalizeRiskDimensions(c.riskDimensions, finalScore, { domain: c.domain }) ?? c.riskDimensions;
    const component: AnalyzedComponent = {
      ...c,
      riskDimensions,
      riskScore: finalScore,
      riskLevel: policy.riskLevel,
      status: "PENDING",
      policyOverride: policy.reason,
    };
    return component;
  });
  emit("score", "completed", `Scored ${scored.length} component(s)`);
  emit("policy", "started", "Applying deterministic policy overrides");
  const pinned = scored.filter((c) => c.policyOverride);
  emit(
    "policy",
    "completed",
    pinned.length > 0
      ? `${pinned.length} component(s) adjusted by policy (${pinned.map((c) => c.domain).join(", ")})`
      : "No deterministic policy overrides fired",
  );

  // Stage 5 — aggregate.
  emit("aggregate", "started", "Aggregating project risk");
  const overallRiskScore = computeOverallRiskScore(scored);
  const riskTier = overallTier(scored);
  const highRiskCount = scored.filter((c) => c.riskLevel === "HIGH").length;
  const result: AnalysisResult = {
    requestId,
    prompt: trimmed,
    source,
    components: scored,
    overallRiskScore,
    riskTier,
    highRiskCount,
    stages,
  };
  emit("aggregate", "completed", `Overall risk ${overallRiskScore}/100 (${riskTier}) — ${highRiskCount} HIGH`);

  return result;
}
