// Auth.js route handler (Phase 6): /api/auth/* (csrf, session, signin, callback, signout).
//
// Sign-in attempts (POST .../callback/credentials) are rate-limited per client IP
// (`auth` bucket) so password guessing is throttled. Every other Auth.js endpoint
// is passed straight through.

import type { NextRequest } from "next/server";
import { handlers } from "@lib/auth/nextauth";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const dynamic = "force-dynamic";

export const { GET } = handlers;

export async function POST(request: NextRequest) {
  if (request.nextUrl.pathname.endsWith("/callback/credentials")) {
    const rateLimit = await checkRateLimit(request, "auth");
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);
  }
  return handlers.POST(request);
}
