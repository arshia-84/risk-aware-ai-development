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

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleAnalyzeRequest(req);
}

export async function GET() {
  return NextResponse.json({ error: "Method not allowed — use POST." }, { status: 405 });
}
