// POST /api/reviewer-requests/[id]/accept — the addressed reviewer accepts
// (Phase P2). Stamps `reviewerId` with the caller and makes them the
// project's designated approver for HIGH-risk tasks. 403 when the caller is
// not the addressed `@reviewerUsername`; 409 once already responded.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { respondToReviewRequest } from "@lib/governance/reviewerRequests";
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
    const outcome = await respondToReviewRequest(
      { actor: actor.actor, requestId: parsedId.data, decision: "ACCEPTED" },
      { requests: resolveReviewerRequestRepository(runtime) },
    );
    if (!outcome.ok) return jsonError(outcome.status, outcome.message, outcome.code);
    return NextResponse.json(
      { ok: true, request: outcome.value.request },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/reviewer-requests/${parsedId.data}/accept`, error);
  }
}
