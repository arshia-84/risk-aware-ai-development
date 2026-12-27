// GET /api/user (Phase P4): the signed-in user's profile.
//
// Returns { user: { id, email, name, username, role, availableAsReviewer } }.
// `username` and `role` come from the session (never a client claim);
// `availableAsReviewer` is read from the database when one is configured and
// defaults to `false` otherwise (no database = nobody can sign in anyway).

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { getUserProfileStore } from "@lib/auth/userProfile";
import { internalErrorResponse } from "@lib/security/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const store = await getUserProfileStore();
    const profile = store ? await store.findById(actor.actor.id).catch(() => null) : null;

    return NextResponse.json(
      {
        user: {
          id: actor.actor.id,
          email: actor.actor.email,
          name: profile?.name ?? actor.actor.name ?? null,
          username: profile?.username ?? actor.actor.username ?? null,
          role: profile?.role ?? actor.actor.role,
          availableAsReviewer: profile?.availableAsReviewer ?? false,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse("GET /api/user", error);
  }
}
