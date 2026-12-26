// POST /api/tasks/[id]/reject — Human Approval Gate (spec 04).
//
// Same authorization rules as `/approve` (`security_reviewer` or `admin`).
// A rejection does not require acknowledging a mitigation: "the recommended
// controls are missing/unsafe" is a valid reason to reject. Any mitigations that
// *are* provided must come from the task's recommended list, and a rationale is
// always required and recorded in the immutable audit ledger.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { rejectTask } from "@lib/governance/approvalService";
import { formatIssues, parseJsonBody, rejectionRequestBodySchema } from "@lib/governance/requestSchema";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import { z } from "zod";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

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
      { tasks: runtime.tasks, ledger: runtime.ledger, sideEffects: runtime.sideEffects },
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
