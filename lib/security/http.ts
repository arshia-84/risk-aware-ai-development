// Small consistent JSON error helper for API routes (Phase 5 hardening).
//
// Error contract used across the API:
//   400 INVALID_INPUT / INVALID_JSON   malformed or Zod-invalid input
//   401 UNAUTHENTICATED / INVALID_ACTOR no session / invalid caller identity (lib/auth)
//   403 FORBIDDEN                       authenticated but not authorized (RBAC)
//   404 TASK_NOT_FOUND                  referenced resource does not exist
//   409 HUMAN_APPROVAL_REQUIRED / …     state conflict (approval gate, VCS policy)
//   429 RATE_LIMITED                    rate limit exceeded (lib/security/rateLimit)
//   500 INTERNAL_ERROR                  unexpected server failure (never a stack trace)
import { NextResponse } from "next/server";

export function jsonError(
  status: number,
  error: string,
  code: string,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json(
    { error, code, ...extra },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function formatZodIssues(issues: readonly { path: PropertyKey[]; message: string }[]): string[] {
  return issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`);
}

export function internalErrorResponse(context: string, error: unknown): NextResponse {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[api] ${context} failed: ${detail}`);
  return jsonError(500, "Internal server error", "INTERNAL_ERROR", { detail });
}
