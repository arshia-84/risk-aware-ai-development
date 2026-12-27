// POST /api/notifications/read — mark every notification addressed to the
// caller as read (Phase P2). The inbox page calls this on mount so the
// account-header badge clears once the user has actually looked.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { internalErrorResponse } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const runtime = await getGovernanceRuntime();
    const repository = resolveReviewerRequestRepository(runtime);
    const updated = await repository.markNotificationsRead(actor.actor.id).catch(() => 0);
    return NextResponse.json({ ok: true, updated }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return internalErrorResponse("POST /api/notifications/read", error);
  }
}
