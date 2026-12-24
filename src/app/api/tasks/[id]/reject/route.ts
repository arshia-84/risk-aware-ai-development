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

  const parsed = rejectionRequestBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", issues: formatIssues(parsed.error) }, { status: 400 });
  }

  const runtime = await getGovernanceRuntime();
  const outcome = await rejectTask(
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
