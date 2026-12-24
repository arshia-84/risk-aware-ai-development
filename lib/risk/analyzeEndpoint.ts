// Shared request handler for `POST /api/projects/analyze` (JSON + SSE)
// and `POST /api/projects/analyze/stream` (SSE).

import { NextResponse } from "next/server";
import { checkRateLimit, rateLimitExceededResponse, type RateLimitBucket } from "../security/rateLimit";
import { getGovernanceRuntime } from "../governance/runtime";
import { persistAnalyzedProject } from "../governance/persistAnalysis";
import { enrichAnalysisComponents } from "./enrichment";
import { runAnalysis } from "./pipeline";
import { analyzeRequestSchema, analyzeResponseSchema } from "./schema";

export function wantsSseResponse(req: Request, bodyStream?: boolean, forceSse = false): boolean {
  if (forceSse || bodyStream === true) return true;
  const accept = req.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) return true;
  try {
    const streamParam = new URL(req.url).searchParams.get("stream");
    return streamParam === "true" || streamParam === "1";
  } catch {
    return false;
  }
}

function formatSseEvent(event: string, data?: unknown): Uint8Array {
  const encoder = new TextEncoder();
  const payload = data === undefined ? "" : `\ndata: ${JSON.stringify(data)}`;
  return encoder.encode(`event: ${event}${payload}\n\n`);
}

export async function handleAnalyzeRequest(
  req: Request,
  options: { forceSse?: boolean; rateLimitBucket?: RateLimitBucket } = {},
): Promise<Response> {
  // Rate limiting runs before any body parsing so abusive traffic is rejected
  // cheaply (Phase 5). The dedicated SSE route passes `analyze-stream`.
  const rateBucket: RateLimitBucket = options.rateLimitBucket ?? (options.forceSse ? "analyze-stream" : "analyze");
  const rateLimit = await checkRateLimit(req, rateBucket);
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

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

  const useSse = wantsSseResponse(req, parsed.data.stream, options.forceSse);

  if (useSse) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data?: unknown) => {
          controller.enqueue(formatSseEvent(event, data));
        };
        try {
          const runtime = await getGovernanceRuntime().catch(() => null);
          const rawResult = await runAnalysis(parsed.data.prompt, {
            onStage: (stage) => send("stage", stage),
          });
          const enrichedComponents = enrichAnalysisComponents(rawResult.components);
          const persisted = await persistAnalyzedProject(runtime, {
            projectId: parsed.data.projectId,
            projectName: parsed.data.projectName,
            prompt: parsed.data.prompt,
            components: enrichedComponents,
          });
          const validated = analyzeResponseSchema.parse({
            ...rawResult,
            projectId: persisted.projectId,
            persisted: persisted.persisted,
            components: enrichedComponents,
          });
          send("result", validated);
          send("done", { ok: true, projectId: persisted.projectId });
        } catch (err) {
          send("error", {
            message: err instanceof Error ? err.message : String(err),
          });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  try {
    const runtime = await getGovernanceRuntime().catch(() => null);
    const rawResult = await runAnalysis(parsed.data.prompt);
    const enrichedComponents = enrichAnalysisComponents(rawResult.components);
    const persisted = await persistAnalyzedProject(runtime, {
      projectId: parsed.data.projectId,
      projectName: parsed.data.projectName,
      prompt: parsed.data.prompt,
      components: enrichedComponents,
    });
    const validated = analyzeResponseSchema.parse({
      ...rawResult,
      projectId: persisted.projectId,
      persisted: persisted.persisted,
      components: enrichedComponents,
    });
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
