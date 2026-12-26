// POST /api/projects/analyze/stream
//
// Dedicated Server-Sent Events endpoint for project requirement analysis.
// Streams each pipeline stage (`parse -> decompose -> score -> policy -> aggregate`)
// as `stage` events, then emits the enriched `result` event and `done`.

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
  return handleAnalyzeRequest(req, { forceSse: true, rateLimitBucket: "analyze-stream" });
}
