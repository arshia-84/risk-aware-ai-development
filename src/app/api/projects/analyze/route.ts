// POST /api/projects/analyze
//
// Analyzes a natural-language requirement prompt: decomposes it into atomic
// components, computes the 5-dimension weighted risk score per component,
// applies deterministic policy overrides (payment/auth/RBAC -> pinned HIGH),
// enriches governance metadata (blast radius, mitigations, consequences), and
// persists/registers analyzed tasks for the Human Approval Gate.
//
// Supports BOTH:
//  - Standard JSON response (default)
//  - Real-time SSE stream when `Accept: text/event-stream`, `?stream=true`,
//    or `{ "stream": true }` is sent. Streams `stage`, `result`, `done`,
//    and `error` events.
//
// Request:  { "prompt": string, "projectId"?: string, "projectName"?: string, "stream"?: boolean }
// Response: { requestId, prompt, projectId, persisted, source, components[],
//             overallRiskScore, riskTier, highRiskCount, stages[] }

import { NextResponse } from "next/server";
import { handleAnalyzeRequest } from "@lib/risk/analyzeEndpoint";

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

export async function POST(req: Request) {
  return handleAnalyzeRequest(req);
}

export async function GET() {
  return NextResponse.json({ error: "Method not allowed — use POST." }, { status: 405 });
}
