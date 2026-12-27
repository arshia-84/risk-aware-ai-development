// POST /api/tasks/[id]/reject — Human Approval Gate (spec 04).
//
// Same authorization rules as `/approve` (`security_reviewer` or `admin`, plus
// the project's designated reviewer for HIGH-risk tasks — Phase P4 lets that
// reviewer be a `developer` who opted in when accepting the request).
// A rejection does not require acknowledging a mitigation: "the recommended
// controls are missing/unsafe" is a valid reason to reject. Any mitigations that
// *are* provided must come from the task's recommended list, and a rationale is
// always required and recorded in the immutable audit ledger.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { rejectTask } from "@lib/governance/approvalService";
import { formatIssues, parseJsonBody, rejectionRequestBodySchema } from "@lib/governance/requestSchema";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { findDesignatedReviewer } from "@lib/governance/reviewerRequests";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import { z } from "zod";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const dynamic = "force-dynamic";

const taskIdParamSchema = z.string().trim().min(1).max(200);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const { id: rawId } = await context.params;
  const parsedId = taskIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    return jsonError(400, "Invalid task id", "INVALID_INPUT");
  }
  const id = parsedId.data;

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  const body = parseJsonBody(await request.text());
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: 400 });
  }

  const parsed = rejectionRequestBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", issues: formatIssues(parsed.error) }, { status: 400 });
  }

  let runtime: Awaited<ReturnType<typeof getGovernanceRuntime>>;
  let outcome: Awaited<ReturnType<typeof rejectTask>>;
  try {
    runtime = await getGovernanceRuntime();
    outcome = await rejectTask(
      {
        taskId: id,
        actor: actor.actor,
        rationale: parsed.data.rationale,
        selectedMitigations: parsed.data.selectedMitigations,
      },
      {
        tasks: runtime.tasks,
        ledger: runtime.ledger,
        sideEffects: runtime.sideEffects,
        // Phase P2: HIGH-risk tasks in a project with an ACCEPTED reviewer
        // request may only be decided by that designated reviewer (or admin).
        findDesignatedReviewer: (projectId) =>
          findDesignatedReviewer(resolveReviewerRequestRepository(runtime), projectId),
      },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/tasks/${id}/reject`, error);
  }

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.message, code: outcome.code, ...(outcome.details ?? {}) },
      { status: outcome.status },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      decision: "REJECTED",
      store: runtime.info(),
      task: {
        id: outcome.task.id,
        projectId: outcome.task.projectId,
        title: outcome.task.title,
        riskLevel: outcome.task.riskLevel,
        riskScore: outcome.task.riskScore,
      },
      entry: outcome.entry,
      chain: {
        verified: outcome.verification.valid,
        algorithm: outcome.verification.algorithm,
        genesisHash: outcome.verification.genesisHash,
        checked: outcome.verification.checked,
        headHash: outcome.verification.headHash,
        ...(outcome.verification.break ? { break: outcome.verification.break } : {}),
      },
      taskStatusUpdated: outcome.taskStatusUpdated,
      sideEffects: outcome.sideEffects,
    },
    { status: 200 },
  );
}
