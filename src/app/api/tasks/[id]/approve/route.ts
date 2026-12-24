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

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  const actor = resolveActor(request);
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

  const runtime = await getGovernanceRuntime();
  const outcome = await approveTask(
    {
      taskId: id,
      actor: actor.actor,
      rationale: parsed.data.rationale,
      selectedMitigations: parsed.data.selectedMitigations,
    },
    { tasks: runtime.tasks, ledger: runtime.ledger, sideEffects: runtime.sideEffects },
  );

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
