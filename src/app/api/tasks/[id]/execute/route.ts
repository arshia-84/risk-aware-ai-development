// POST /api/tasks/[id]/execute
//
// Runs a single task through the Phase 2 autonomy pipeline (router -> code
// generation -> static check -> sandbox check -> reviewable diff), enforcing
// the Phase 3 Human Approval Gate server-side against the append-only audit
// ledger for HIGH-risk tasks.

import { NextResponse } from "next/server";
import { executeTaskWithGovernance, type TaskExecutionInput } from "@lib/autonomy/taskExecution";
import { getGovernanceRuntime } from "@lib/governance/runtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: Partial<TaskExecutionInput> = {};
  try {
    const raw = await request.text();
    if (raw.trim()) {
      body = JSON.parse(raw) as Partial<TaskExecutionInput>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const runtime = await getGovernanceRuntime();
  const result = await executeTaskWithGovernance(
    {
      ...body,
      taskId: id,
    },
    runtime,
  );

  const status = result.ok ? 200 : result.blocked ? 409 : 500;
  return NextResponse.json(result, { status });
}
