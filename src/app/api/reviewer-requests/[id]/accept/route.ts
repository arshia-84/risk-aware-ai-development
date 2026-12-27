// POST /api/reviewer-requests/[id]/accept — the addressed reviewer accepts
// (Phase P2, extended in P4 for developer opt-in).
//
// Only the user the request is addressed to may respond (403 otherwise), and
// only while it is PENDING (409 after that). Accepting stamps `reviewerId`
// with the caller and makes them the project's designated approver for
// HIGH-risk tasks.
//
// Phase P4 body (optional): { "availableAsReviewer": boolean }
//   * A `developer` MUST send `true` (the "I agree to act as security reviewer
//     for this project" checkbox) — 403 REVIEWER_OPT_IN_REQUIRED otherwise.
//   * Sending `true` also persists `User.availableAsReviewer = true`, so the
//     consent shows up on /dashboard/settings and later requests behave
//     consistently. Security reviewers/admins may omit it.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { getUserProfileStore } from "@lib/auth/userProfile";
import { respondToReviewRequest } from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

const idParamSchema = z.string().trim().min(1).max(200);

const acceptBodySchema = z
  .object({
    availableAsReviewer: z.boolean().optional(),
    agreeToActAsReviewer: z.boolean().optional(),
  })
  .optional()
  .nullable();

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

  // The body is optional (an empty POST is a plain accept), so an unreadable
  // body is only an error when it is actually malformed JSON.
  let body: unknown = null;
  const raw = await request.text();
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      return jsonError(400, "Invalid JSON body", "INVALID_JSON");
    }
  }
  const parsedBody = acceptBodySchema.safeParse(body);
  if (!parsedBody.success) {
    return jsonError(400, "Invalid request", "INVALID_INPUT", {
      issues: parsedBody.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`),
    });
  }
  const optIn = parsedBody.data?.availableAsReviewer === true || parsedBody.data?.agreeToActAsReviewer === true;

  try {
    const runtime = await getGovernanceRuntime();
    const profileStore = await getUserProfileStore().catch(() => null);
    const outcome = await respondToReviewRequest(
      { actor: actor.actor, requestId: parsedId.data, decision: "ACCEPTED", optIn },
      {
        requests: resolveReviewerRequestRepository(runtime),
        // Phase P4: persist the opt-in (best-effort; the accept stands anyway).
        setUserAvailableAsReviewer: async (userId, available) => {
          if (!profileStore) return null;
          return profileStore.setAvailableAsReviewer(userId, available);
        },
      },
    );
    if (!outcome.ok) return jsonError(outcome.status, outcome.message, outcome.code);
    return NextResponse.json(
      { ok: true, request: outcome.value.request, reviewerOptedIn: outcome.value.reviewerOptedIn },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/reviewer-requests/${parsedId.data}/accept`, error);
  }
}
