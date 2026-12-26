// POST /api/auth/signup (Phase 6): create a developer account.
//
// Body: { "email": string, "password": string (>= 8, <= 72 bytes), "name"?: string }
// 201 → { ok: true, user: { id, email, name, role: "developer" } }. The caller then
// signs in through Auth.js (`signIn("credentials", …)`), so this endpoint never
// sets a session cookie itself.
// 400 INVALID_INPUT · 409 EMAIL_TAKEN · 429 RATE_LIMITED · 503 AUTH_STORE_UNAVAILABLE

import { NextResponse } from "next/server";
import { createAccount, EmailTakenError } from "@lib/auth/accounts";
import { getAccountRepository } from "@lib/auth/userStore";
import { signupSchema } from "@lib/auth/validation";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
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

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, "auth");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(await request.text()) as unknown;
  } catch {
    return jsonError(400, "Invalid JSON body", "INVALID_JSON");
  }

  const parsed = signupSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(400, "Invalid request", "INVALID_INPUT", { issues: formatZodIssues(parsed.error.issues) });
  }

  const repository = await getAccountRepository();
  if (!repository) {
    return jsonError(503, "Account storage is not configured (DATABASE_URL).", "AUTH_STORE_UNAVAILABLE");
  }

  try {
    const user = await createAccount(parsed.data, repository);
    return NextResponse.json({ ok: true, user }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof EmailTakenError) {
      return jsonError(409, error.message, "EMAIL_TAKEN");
    }
    return internalErrorResponse("POST /api/auth/signup", error);
  }
}
