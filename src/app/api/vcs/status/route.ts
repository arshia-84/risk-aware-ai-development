// GET /api/vcs/status
//
// Reports whether GitHub VCS integration (`GITHUB_TOKEN` + optional `GITHUB_REPO`)
// is configured in the current environment, without ever leaking the secret token.

import { NextResponse } from "next/server";
import { getVcsConfigStatus } from "@lib/vcs/github";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json(getVcsConfigStatus(), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
