// POST /api/projects/analyze
//
// Analyzes a natural-language requirement prompt: decomposes it into atomic
// components, computes the 5-dimension weighted risk score per component,
// applies deterministic policy overrides (payment/auth/RBAC → pinned HIGH),
// and returns a validated JSON payload.
//
// Request:  { "prompt": string, "projectId"?: string }
// Response: { requestId, prompt, source, components[], overallRiskScore,
//             riskTier, highRiskCount, stages[] }  — see lib/risk/schema.ts
//
// Notes:
//  - No LLM key required: falls back to the deterministic heuristic decomposition.
//  - Stateless by design (no DB writes); wiring to Project/TaskComponent is Phase 3.

import { NextResponse } from "next/server";
import { analyzeResponseSchema, analyzeRequestSchema } from "@lib/risk/schema";
import { runAnalysis } from "@lib/risk/pipeline";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = analyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid request",
        issues: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
      },
      { status: 400 },
    );
  }

  try {
    const result = await runAnalysis(parsed.data.prompt);
    const validated = analyzeResponseSchema.parse(result);
    return NextResponse.json(validated);
  } catch (err) {
    return NextResponse.json(
      {
        error: "Analysis failed",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  }
}

export async function GET() {
  return NextResponse.json({ error: "Method not allowed — use POST." }, { status: 405 });
}
