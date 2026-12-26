// POST /api/projects/analyze/stream
//
// Dedicated Server-Sent Events endpoint for project requirement analysis.
// Streams each pipeline stage (`parse -> decompose -> score -> policy -> aggregate`)
// as `stage` events, then emits the enriched `result` event and `done`.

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
  return handleAnalyzeRequest(req, { forceSse: true, rateLimitBucket: "analyze-stream" });
}
