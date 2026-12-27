// GET /api/tasks/[id]/handoff — governance-signed Handoff Prompt for any coding agent.
//
//   LOW / MEDIUM  -> 200 { prompt, format: "markdown", tier, ready: true }
//   HIGH approved -> 200 (prompt includes reviewer mitigations, rationale, audit id, entry hash)
//   HIGH not approved / rejected -> 409 APPROVAL_REQUIRED { tier, ready: false }
//   AI not configured (dev/prod, no key) -> 503 AI_NOT_CONFIGURED
//   AI provider failure              -> 502 AI_UPSTREAM_FAILED
//
// Phase P1 — cached prompts: the generated prompt is persisted on the task
// (`TaskComponent.handoffPrompt` + `handoffGeneratedAt`, or the local registry
// in no-DB mode). Every later request returns that stored text with
// `cached: true` and does NOT call the AI. Only `?regenerate=true` from an
// admin re-runs generation. Refreshing a project page therefore costs nothing
// and can never produce a different prompt.
//
// The prompt text is LLM-generated (`lib/ai/llmHandoff.ts`); the deterministic
// template is used only by the test-only mock gate. The HIGH-risk approval
// status comes from the append-only audit ledger, never from the client, and
// is checked before any LLM call — including before a cached prompt is
// released, so a rejected task cannot leak a previously generated prompt.
//
// Identity: any authenticated session may read a handoff prompt (developers paste
// them into their agents).

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { generateHandoffPrompt } from "@lib/ai/llmHandoff";
import { getHandoffAvailability, type HandoffApproval, type HandoffProjectContext } from "@lib/ai/handoffPrompt";
import { AiNotConfiguredError, AiUpstreamError } from "@lib/ai/provider";
import { getLatestTaskDecision } from "@lib/governance/auditLookup";
import { findStoredTaskDetail } from "@lib/governance/taskRegistry";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const dynamic = "force-dynamic";

const taskIdParamSchema = z.string().trim().min(1).max(200);

/** `?regenerate=true` (admin only) discards the cached prompt and re-runs the AI. */
function regenerateRequested(request: Request): boolean {
  try {
    const value = new URL(request.url).searchParams.get("regenerate");
    return value === "true" || value === "1";
  } catch {
    return false;
  }
}

/** Accepts a bare `owner/repo` label for prompt context; anything else is ignored. */
function repoLabelFromEnv(): string | undefined {
  const raw = process.env.GITHUB_REPO?.trim();
  if (!raw) return undefined;
  return /^[\w.-]+\/[\w.-]+$/.test(raw) ? raw : undefined;
}

function projectContextFromEnv(projectId: string | null): HandoffProjectContext {
  const repo = repoLabelFromEnv();
  return {
    projectId,
    ...(repo ? { githubRepo: repo } : {}),
    baseBranch: process.env.GITHUB_BASE_BRANCH?.trim() || "main",
  };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  const { id } = await context.params;
  const parsedId = taskIdParamSchema.safeParse(id);
  if (!parsedId.success) {
    return jsonError(400, "Invalid task id", "INVALID_INPUT", { issues: formatZodIssues(parsedId.error.issues) });
  }

  try {
    const runtimeState = await getGovernanceRuntime();
    const task = await runtimeState.tasks.findTask(parsedId.data);
    if (!task) return jsonError(404, `Task "${parsedId.data}" was not found.`, "TASK_NOT_FOUND");

    // Rich risk details (dimensions, failure modes, blast radius) are available for
    // catalog and analyzed tasks. Database tasks carry only the core fields.
    const detail = findStoredTaskDetail(task.id);

    let approval: HandoffApproval | null = null;
    if (task.riskLevel === "HIGH") {
      const decision = await getLatestTaskDecision(runtimeState.ledger, task.id, task.projectId);
      if (decision.entry && decision.status !== "PENDING") {
        approval = {
          decision: decision.status,
          auditId: decision.entry.id,
          entryHash: decision.entry.entryHash,
          reviewerEmail: decision.entry.actorEmail,
          reviewerRole: decision.entry.role,
          approvedAt: decision.entry.createdAt,
          rationale: decision.entry.rationale,
          selectedMitigations: decision.entry.selectedMitigations,
        };
      }
    }

    const availability = getHandoffAvailability({ riskLevel: task.riskLevel }, approval);
    if (!availability.ready) {
      return NextResponse.json(
        {
          error: availability.reason,
          code: "APPROVAL_REQUIRED",
          tier: task.riskLevel,
          ready: false,
        },
        { status: 409 },
      );
    }

    // Phase P1: serve the persisted prompt. The approval gate above runs first,
    // so a cached prompt can never bypass it.
    const regenerate = regenerateRequested(request);
    if (regenerate && actor.actor.role !== "admin") {
      return jsonError(
        403,
        "Only an admin may regenerate a handoff prompt; the stored prompt is returned as-is.",
        "FORBIDDEN",
      );
    }
    if (!regenerate && typeof task.handoffPrompt === "string" && task.handoffPrompt.trim()) {
      return NextResponse.json(
        {
          prompt: task.handoffPrompt,
          format: "markdown",
          tier: task.riskLevel,
          ready: true,
          cached: true,
          ...(task.handoffGeneratedAt ? { generatedAt: task.handoffGeneratedAt } : {}),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const generatedAt = new Date().toISOString();
    const prompt = await generateHandoffPrompt(
      {
        id: task.id,
        title: task.title,
        prompt: task.prompt,
        riskLevel: task.riskLevel,
        riskScore: task.riskScore,
        recommendedMitigations: task.recommendedMitigations,
        whyRisky: detail?.whyRisky,
        whatCouldGoWrong: detail?.whatCouldGoWrong,
        recommendedAction: detail?.recommendedAction,
        description: detail?.description,
        acceptanceCriteria: detail?.acceptanceCriteria,
        blastRadius: detail?.blastRadius,
        potentialConsequences: detail?.potentialConsequences,
        riskDimensions: detail?.riskDimensions,
      },
      {
        project: projectContextFromEnv(task.projectId),
        approval,
        generatedAt,
      },
    );

    // Cache it on the task (best-effort: a static catalog task has no row).
    const stored = (await runtimeState.tasks.saveHandoffPrompt?.(task.id, prompt, generatedAt)) ?? false;

    return NextResponse.json(
      {
        prompt,
        format: "markdown",
        tier: task.riskLevel,
        ready: true,
        cached: false,
        generatedAt,
        stored,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof AiNotConfiguredError) {
      return NextResponse.json(
        { error: "AI is not configured", code: error.code, detail: error.message },
        { status: error.status },
      );
    }
    if (error instanceof AiUpstreamError) {
      return NextResponse.json(
        { error: "AI provider request failed", code: error.code, detail: error.message },
        { status: error.status },
      );
    }
    return internalErrorResponse("handoff prompt", error);
  }
}
