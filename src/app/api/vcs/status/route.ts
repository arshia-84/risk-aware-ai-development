// GET /api/vcs/status
//
// Reports whether GitHub VCS integration (`GITHUB_TOKEN` + optional `GITHUB_REPO`)
// is configured in the current environment, without ever leaking the secret token.
// Rate-limited under the `vcs` bucket (Phase 5).

import { NextResponse } from "next/server";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import { getVcsConfigStatus } from "@lib/vcs/github";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const rateLimit = await checkRateLimit(request, "vcs");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  return NextResponse.json(getVcsConfigStatus(), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
