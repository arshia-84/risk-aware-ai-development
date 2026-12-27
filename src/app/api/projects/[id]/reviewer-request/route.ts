// POST /api/projects/[id]/reviewer-request — ask a named security reviewer
// to become this project's designated approver (Phase P2).
//
// Body: { "reviewerUsername": string, "message"?: string (<= 1000 chars) }
//
// Rules (lib/governance/reviewerRequests.ts): the caller must own the project
// (404 otherwise, so ids stay unenumerable); the username must exist (403 with
// a clear message otherwise — ANY existing user is addressable); at most one
// PENDING request (and one ACCEPTED reviewer) per project (409). Naming
// yourself is the "I will handle approvals myself" option and starts ACCEPTED
// (it also records the reviewer opt-in). Limited to 5/min per project.
//
// Phase P4: a `developer` can be asked too. The response carries
// `reviewerRole` and `reviewerAvailableAsReviewer` so the UI can explain that a
// developer must tick the opt-in checkbox before accepting.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { createReviewRequest, REVIEW_MESSAGE_MAX_LENGTH } from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

const projectIdParamSchema = z.string().trim().min(1).max(200);

const createReviewerRequestSchema = z.object({
  reviewerUsername: z.string().trim().min(1, "Enter the security reviewer's username.").max(64),
  message: z.string().trim().max(REVIEW_MESSAGE_MAX_LENGTH, `The message must be at most ${REVIEW_MESSAGE_MAX_LENGTH} characters.`).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await context.params;
  const parsedId = projectIdParamSchema.safeParse(rawId);
  if (!parsedId.success) return jsonError(400, "Invalid project id", "INVALID_INPUT");
  const projectId = parsedId.data;

  const rateLimit = await checkRateLimit(request, "reviewer-request", process.env, projectId);
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return jsonError(400, "Invalid JSON body", "INVALID_JSON");
  }
  const parsed = createReviewerRequestSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return jsonError(400, first?.message ?? "Invalid request", "INVALID_INPUT", {
      issues: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
    });
  }

  try {
    const runtime = await getGovernanceRuntime();
    const outcome = await createReviewRequest(
      {
        actor: actor.actor,
        projectId,
        reviewerUsername: parsed.data.reviewerUsername,
        message: parsed.data.message ?? null,
      },
      { requests: resolveReviewerRequestRepository(runtime) },
    );
    if (!outcome.ok) {
      return jsonError(outcome.status, outcome.message, outcome.code);
    }
    return NextResponse.json(
      {
        ok: true,
        request: outcome.value.request,
        selfDesignated: outcome.value.selfDesignated,
        // Phase P4: lets the UI tell the requester that a developer reviewer
        // still has to opt in before accepting.
        reviewerRole: outcome.value.reviewerRole,
        reviewerAvailableAsReviewer: outcome.value.reviewerAvailableAsReviewer,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse(`POST /api/projects/${projectId}/reviewer-request`, error);
  }
}
