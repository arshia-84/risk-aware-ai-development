// POST /api/tasks/[id]/approve — Human Approval Gate (spec 04).
//
// Authorization: `security_reviewer` or `admin` only (server-side, see
// lib/auth/rbac.ts). The role is resolved through the governance store, so a
// claimed `x-actor-role` cannot override the persisted role.
//
// Body: { "selectedMitigations": string[] (>= 1), "rationale": string }
//
// On success the decision is appended to the immutable, hash-chained
// `ApprovalAuditLog`, the task status is set to APPROVED (Prisma) and the
// trusted autonomy state + BullMQ development job are attempted best-effort.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { approveTask } from "@lib/governance/approvalService";
import { approvalRequestBodySchema, formatIssues, parseJsonBody } from "@lib/governance/requestSchema";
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

  const parsed = approvalRequestBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", issues: formatIssues(parsed.error) }, { status: 400 });
  }

  let runtime: Awaited<ReturnType<typeof getGovernanceRuntime>>;
  let outcome: Awaited<ReturnType<typeof approveTask>>;
  try {
    runtime = await getGovernanceRuntime();
    outcome = await approveTask(
      {
        taskId: id,
        actor: actor.actor,
        rationale: parsed.data.rationale,
        selectedMitigations: parsed.data.selectedMitigations,
      },
      { tasks: runtime.tasks, ledger: runtime.ledger, sideEffects: runtime.sideEffects },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/tasks/${id}/approve`, error);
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
      decision: "APPROVED",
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
