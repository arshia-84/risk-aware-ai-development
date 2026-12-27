// POST /api/auth/signup (Phase 6): create a developer account.
//
// Body: { "email": string, "username": string (3-32, unique),
//         "password": string (>= 8, <= 72 bytes), "name"?: string }
// 201 → { ok: true, user: { id, email, username, name, role: "developer" } }. The
// caller then signs in through Auth.js (`signIn("credentials", …)`), so this
// endpoint never sets a session cookie itself.
// 400 INVALID_INPUT · 409 EMAIL_TAKEN / USERNAME_TAKEN · 429 RATE_LIMITED
// 503 AUTH_STORE_UNAVAILABLE
//
// Phase P1: `username` is required for every new account and unique in the
// database — a duplicate handle answers 409 USERNAME_TAKEN, a duplicate email
// 409 EMAIL_TAKEN.

import { NextResponse } from "next/server";
import { createAccount, EmailTakenError, UsernameTakenError } from "@lib/auth/accounts";
import { getAccountRepository } from "@lib/auth/userStore";
import { signupSchema } from "@lib/auth/validation";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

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
    if (error instanceof UsernameTakenError) {
      return jsonError(409, error.message, "USERNAME_TAKEN");
    }
    return internalErrorResponse("POST /api/auth/signup", error);
  }
}
