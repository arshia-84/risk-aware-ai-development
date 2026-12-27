// POST /api/reviewer-requests/[id]/cancel — the requester cancels a PENDING
// request (Phase P2 -> CANCELLED). Only the original requester (or an admin)
// may cancel; 409 once the request has been responded to.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { cancelReviewRequest } from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

const idParamSchema = z.string().trim().min(1).max(200);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const { id: rawId } = await context.params;
  const parsedId = idParamSchema.safeParse(rawId);
  if (!parsedId.success) return jsonError(400, "Invalid review request id", "INVALID_INPUT");

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const runtime = await getGovernanceRuntime();
    const outcome = await cancelReviewRequest(
      { actor: actor.actor, requestId: parsedId.data },
      { requests: resolveReviewerRequestRepository(runtime) },
    );
    if (!outcome.ok) return jsonError(outcome.status, outcome.message, outcome.code);
    return NextResponse.json(
      { ok: true, request: outcome.value.request },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/reviewer-requests/${parsedId.data}/cancel`, error);
  }
}
