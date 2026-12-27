// PATCH /api/user/availability (Phase P4): the "Available to act as security
// reviewer" toggle on /dashboard/settings.
//
// Body: { "availableAsReviewer": boolean }
// 200 → { ok: true, availableAsReviewer }
// 400 INVALID_INPUT · 401 UNAUTHENTICATED · 503 AUTH_STORE_UNAVAILABLE
//
// The flag (`User.availableAsReviewer`) is what lets a developer act as a
// project's designated security reviewer. Ticking the opt-in checkbox in the
// inbox sets it too (POST /api/reviewer-requests/[id]/accept).
//
// The body accepts the boolean under `availableAsReviewer` (preferred) or the
// short alias `available` — one of them is required.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { getUserProfileStore } from "@lib/auth/userProfile";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";

const availabilitySchema = z
  .object({
    availableAsReviewer: z.boolean().optional(),
    available: z.boolean().optional(),
  })
  .refine((value) => value.availableAsReviewer !== undefined || value.available !== undefined, {
    message: "availableAsReviewer (boolean) is required.",
  });

export async function PATCH(request: Request) {
  const rateLimit = await checkRateLimit(request, "auth");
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

  const parsed = availabilitySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, parsed.error.issues[0]?.message ?? "Invalid request", "INVALID_INPUT", {
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`),
    });
  }
  const available = parsed.data.availableAsReviewer ?? parsed.data.available!;

  const store = await getUserProfileStore();
  if (!store) {
    return jsonError(
      503,
      "Account storage is not configured (DATABASE_URL), so the reviewer availability cannot be saved.",
      "AUTH_STORE_UNAVAILABLE",
    );
  }

  try {
    const updated = await store.setAvailableAsReviewer(actor.actor.id, available);
    console.info(
      `[profile] user ${actor.actor.id} ${available ? "opted in to" : "opted out of"} acting as security reviewer`,
    );
    return NextResponse.json(
      { ok: true, availableAsReviewer: updated.availableAsReviewer },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse("PATCH /api/user/availability", error);
  }
}
