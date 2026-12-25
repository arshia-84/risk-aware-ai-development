// Auth.js route handler (Phase 6): /api/auth/* (csrf, session, signin, callback, signout).
//
// Sign-in attempts (POST .../callback/credentials) are rate-limited per client IP
// (`auth` bucket) so password guessing is throttled. Every other Auth.js endpoint
// is passed straight through.

import type { NextRequest } from "next/server";
import { handlers } from "@lib/auth/nextauth";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const { GET } = handlers;

export async function POST(request: NextRequest) {
  if (request.nextUrl.pathname.endsWith("/callback/credentials")) {
    const rateLimit = await checkRateLimit(request, "auth");
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);
  }
  return handlers.POST(request);
}
