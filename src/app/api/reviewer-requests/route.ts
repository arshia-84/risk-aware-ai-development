// GET /api/reviewer-requests — the reviewer's inbox + badge counts (Phase P2).
//
// Query: ?status=pending|accepted|rejected|cancelled|history|all (default
// pending). "Current user only": inbox rows are the requests addressed to the
// caller — pending ones by `reviewerUsername`, answered ones by `reviewerId`
// (so renaming a user keeps their history); `?box=sent` switches to requests
// the caller sent.
// `history` = ACCEPTED + REJECTED addressed to the caller. The response also
// carries badge counts (pending asks + unread accept/reject responses) used
// by the account-header Inbox badge.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import {
  isReviewRequestStatus,
  listRequestsForReviewer,
  reviewerInboxCounts,
  type ReviewRequestStatus,
} from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { internalErrorResponse } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

function statusesFor(param: string | null): ReviewRequestStatus[] | null {
  switch ((param ?? "pending").trim().toLowerCase()) {
    case "pending":
      return ["PENDING"];
    case "history":
      return ["ACCEPTED", "REJECTED"];
    case "all":
      return ["PENDING", "ACCEPTED", "REJECTED", "CANCELLED"];
    default: {
      const upper = (param ?? "").trim().toUpperCase();
      return isReviewRequestStatus(upper) ? [upper] : ["PENDING"];
    }
  }
}

export async function GET(request: Request) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const url = new URL(request.url);
    const box = (url.searchParams.get("box") ?? "inbox").trim().toLowerCase();
    const statuses = statusesFor(url.searchParams.get("status"));

    const runtime = await getGovernanceRuntime();
    const repository = resolveReviewerRequestRepository(runtime);
    const counts = await reviewerInboxCounts(repository, actor.actor).catch(() => null);

    let requests;
    if (box === "sent") {
      requests = await repository.listRequests({ requesterId: actor.actor.id, statuses: statuses ?? undefined });
    } else {
      // Phase P4: answered rows are matched by the stamped `reviewerId` (so a
      // username change never hides them); pending rows still match the
      // `reviewerUsername` snapshot, which is all they have.
      requests = await listRequestsForReviewer(repository, actor.actor, statuses ?? ["PENDING"]);
    }

    return NextResponse.json(
      {
        requests,
        box,
        counts: counts ?? { username: null, pendingForMe: 0, respondedForMe: 0, unreadNotifications: 0, badgeCount: 0 },
        pendingCount: counts?.pendingForMe ?? 0,
        badgeCount: counts?.badgeCount ?? 0,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse("GET /api/reviewer-requests", error);
  }
}
