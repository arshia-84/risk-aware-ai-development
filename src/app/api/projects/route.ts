// GET /api/projects — the signed-in user's analyzed projects (Phase 7).
//
// Listing is scoped to the current user in the repository layer
// (`listForUser`): a developer sees only their own projects, never another
// user's. Each project carries its derived summary (task count, highest
// risk tier, last analyzed, status) with the audit ledger's latest decision
// per task overlaid by `serializeProject`.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { serializeProject } from "@lib/governance/projects";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { internalErrorResponse } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const runtimeState = await getGovernanceRuntime();
    const repository = resolveProjectRepository(runtimeState);
    const records = await repository.listForUser({ id: actor.actor.id, email: actor.actor.email });

    const projects = await Promise.all(
      records.map(async (record) => {
        const entries = await runtimeState.ledger.listByProject(record.id).catch(() => []);
        return serializeProject(record, entries);
      }),
    );

    return NextResponse.json(
      {
        projects,
        store: runtimeState.info(),
        owner: { id: actor.actor.id, email: actor.actor.email, role: actor.actor.role },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse("GET /api/projects", error);
  }
}
