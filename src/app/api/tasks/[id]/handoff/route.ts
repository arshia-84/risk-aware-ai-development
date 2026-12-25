// GET /api/tasks/[id]/handoff — governance-signed Handoff Prompt for any coding agent.
//
//   LOW / MEDIUM  -> 200 { prompt, format: "markdown", tier, ready: true }
//   HIGH approved -> 200 (prompt includes reviewer mitigations, rationale, audit id, entry hash)
//   HIGH not approved / rejected -> 409 APPROVAL_REQUIRED { tier, ready: false }
//
// Identity: any authenticated session may read a handoff prompt (developers paste
// them into their agents). The HIGH-risk approval status comes from the append-only
// audit ledger, never from the client.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { buildHandoffPrompt, getHandoffAvailability, type HandoffApproval, type HandoffProjectContext } from "@lib/ai/handoffPrompt";
import { getLatestTaskDecision } from "@lib/governance/auditLookup";
import { findStoredTaskDetail } from "@lib/governance/demoCatalog";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import { parseGitHubRepo } from "@lib/vcs/github";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const taskIdParamSchema = z.string().trim().min(1).max(200);

function projectContextFromEnv(projectId: string | null): HandoffProjectContext {
  const repo = parseGitHubRepo(process.env.GITHUB_REPO);
  return {
    projectId,
    ...(repo ? { githubRepo: `${repo.owner}/${repo.repo}` } : {}),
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

    const prompt = buildHandoffPrompt(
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
        blastRadius: detail?.blastRadius,
        potentialConsequences: detail?.potentialConsequences,
        riskDimensions: detail?.riskDimensions,
      },
      {
        project: projectContextFromEnv(task.projectId),
        approval,
        generatedAt: new Date().toISOString(),
      },
    );

    return NextResponse.json({ prompt, format: "markdown", tier: task.riskLevel, ready: true });
  } catch (error) {
    return internalErrorResponse("handoff prompt", error);
  }
}
