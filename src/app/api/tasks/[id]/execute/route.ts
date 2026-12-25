// POST /api/tasks/[id]/execute
//
// Runs a single task through the Phase 2 autonomy pipeline (router -> code
// generation -> static check -> sandbox check -> reviewable diff), enforcing
// the Phase 3 Human Approval Gate server-side against the append-only audit
// ledger for HIGH-risk tasks.
//
// Phase 5 hardening: per-IP rate limiting (`tasks` bucket), Zod validation
// of the path parameter and every body field, and a consistent JSON error
// contract (400 INVALID_INPUT / 409 gate conflicts / 429 RATE_LIMITED /
// 500 INTERNAL_ERROR). Client-supplied `riskTier` etc. are only hints — the
// service re-resolves authoritative task metadata server-side, and the
// HIGH-risk gate decision always comes from the audit ledger.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { executeTaskWithGovernance } from "@lib/autonomy/taskExecution";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { formatZodIssues, internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const taskIdParamSchema = z.string().trim().min(1).max(200);

const mitigationListSchema = z.array(z.string().trim().min(1).max(500)).max(32);

const executeBodySchema = z.object({
  taskId: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(240).optional(),
  prompt: z.string().trim().min(1).max(20_000).optional(),
  riskTier: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
  riskScore: z.number().min(0).max(100).optional(),
  whyRisky: z.string().max(2_000).optional(),
  whatCouldGoWrong: z.string().max(2_000).optional(),
  recommendedAction: z.string().max(2_000).optional(),
  recommendedMitigations: mitigationListSchema.optional(),
  selectedMitigations: mitigationListSchema.optional(),
  baseFiles: z
    .record(z.string().max(256_000))
    .refine((files) => Object.keys(files).length <= 50, "at most 50 base files may be supplied")
    .refine(
      (files) => Object.keys(files).every((path) => path.length >= 1 && path.length <= 500),
      "base file paths must be 1–500 characters",
    )
    .optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  // Phase 6: execution requires an authenticated session (any role may run the
  // autonomy pipeline; approval of HIGH-risk tasks is still enforced by the ledger).
  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  const { id } = await context.params;
  const parsedId = taskIdParamSchema.safeParse(id);
  if (!parsedId.success) {
    return jsonError(400, "Invalid task id", "INVALID_INPUT", { issues: formatZodIssues(parsedId.error.issues) });
  }

  let rawBody: unknown = {};
  try {
    const raw = await request.text();
    if (raw.trim()) rawBody = JSON.parse(raw) as unknown;
  } catch {
    return jsonError(400, "Invalid JSON body", "INVALID_JSON");
  }

  const parsedBody = executeBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonError(400, "Invalid request", "INVALID_INPUT", {
      issues: formatZodIssues(parsedBody.error.issues),
    });
  }

  try {
    const runtime = await getGovernanceRuntime();
    const result = await executeTaskWithGovernance(
      {
        ...parsedBody.data,
        taskId: parsedId.data,
      },
      runtime,
    );

    const status = result.ok ? 200 : result.blocked ? 409 : 500;
    return NextResponse.json(result, { status });
  } catch (error) {
    return internalErrorResponse(`POST /api/tasks/${parsedId.data}/execute`, error);
  }
}
