// PUT /api/user/username (Phase P4): let a signed-in user change their own
// unique handle.
//
// Body: { "username": string }
// 200 → { ok: true, username } (the stored, normalized handle)
// 400 INVALID_INPUT / USERNAME_UNCHANGED · 401 UNAUTHENTICATED
// 409 USERNAME_TAKEN · 429 RATE_LIMITED (5 changes per hour per user)
// 503 AUTH_STORE_UNAVAILABLE
//
// Why it matters: `User.username` addresses reviewer requests (`@username`)
// and matches inbox rows. Existing `ReviewRequest.reviewerUsername` values are
// historical snapshots and are deliberately NOT rewritten — inbox matching
// prefers the stamped `reviewerId` wherever it exists
// (lib/governance/reviewerRequests.ts), so an accepted/answered request keeps
// working after a rename.
//
// Normalization/format come from the SAME zod schema family as signup
// (lib/auth/validation.ts): trimmed, 3–30 chars of [A-Za-z0-9_.-], then
// lowercased, and never a reserved word.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { changeUsername, getUserProfileStore } from "@lib/auth/userProfile";
import { usernameUpdateSchema } from "@lib/auth/validation";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.

export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  // Per-user limit: a rename is a rare, deliberate action (5 per hour).
  const rateLimit = await checkRateLimit(request, "username", process.env, actor.actor.id);
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return jsonError(400, "Invalid JSON body", "INVALID_JSON");
  }

  const parsed = usernameUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "Invalid request", "INVALID_INPUT", { issues: formatZodIssues(parsed.error.issues) });
  }

  const store = await getUserProfileStore();
  if (!store) {
    return jsonError(
      503,
      "Account storage is not configured (DATABASE_URL), so the username cannot be changed.",
      "AUTH_STORE_UNAVAILABLE",
    );
  }

  try {
    const outcome = await changeUsername(
      { userId: actor.actor.id, currentUsername: actor.actor.username ?? null, requested: parsed.data.username },
      store,
    );
    if (!outcome.ok) return jsonError(outcome.status, outcome.message, outcome.code);

    // Audit trail in the server log: who renamed, from what, to what. No secrets.
    console.info(
      `[profile] username changed for user ${actor.actor.id}: @${actor.actor.username ?? "(none)"} → @${outcome.username}`,
    );

    return NextResponse.json(
      { ok: true, username: outcome.username },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse("PUT /api/user/username", error);
  }
}
