// POST /api/projects/analyze/stream
//
// Server-Sent Events variant of the analyze endpoint. Streams each pipeline
// stage (parse → decompose → score → policy → aggregate) as `stage` events,
// then emits a final `result` event and closes.
//
// Event stream:
//   event: stage   data: { name, status, message }
//   event: result  data: { requestId, prompt, source, components[], ... }
//   event: done
//   event: error   data: { message }   (on failure)

import { analyzeRequestSchema } from "@lib/risk/schema";
import { runAnalysis } from "@lib/risk/pipeline";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = analyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        error: "Invalid request",
        issues: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data?: unknown) => {
        const payload = data === undefined ? "" : `\ndata: ${JSON.stringify(data)}`;
        controller.enqueue(encoder.encode(`event: ${event}${payload}\n\n`));
      };
      try {
        const result = await runAnalysis(parsed.data.prompt, {
          onStage: (stage) => send("stage", stage),
        });
        send("result", result);
        send("done");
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
