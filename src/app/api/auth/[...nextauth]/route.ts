// Auth.js route handler (Phase 6): /api/auth/* (csrf, session, signin, callback, signout).
//
// Sign-in attempts (POST .../callback/credentials) are rate-limited per client IP
// (`auth` bucket) so password guessing is throttled. Every other Auth.js endpoint
// is passed straight through.

import type { NextRequest } from "next/server";
import { handlers } from "@lib/auth/nextauth";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

export const dynamic = "force-dynamic";

export const { GET } = handlers;

export async function POST(request: NextRequest) {
  if (request.nextUrl.pathname.endsWith("/callback/credentials")) {
    const rateLimit = await checkRateLimit(request, "auth");
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);
  }
  return handlers.POST(request);
}
