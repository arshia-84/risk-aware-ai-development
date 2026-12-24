// POST /api/projects/analyze/stream
//
// Dedicated Server-Sent Events endpoint for project requirement analysis.
// Streams each pipeline stage (`parse -> decompose -> score -> policy -> aggregate`)
// as `stage` events, then emits the enriched `result` event and `done`.

import { handleAnalyzeRequest } from "@lib/risk/analyzeEndpoint";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleAnalyzeRequest(req, { forceSse: true, rateLimitBucket: "analyze-stream" });
}
