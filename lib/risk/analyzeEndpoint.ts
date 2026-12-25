// Shared request handler for `POST /api/projects/analyze` (JSON + SSE)
// and `POST /api/projects/analyze/stream` (SSE).

import { NextResponse } from "next/server";
import { resolveActor } from "../auth/actor";
import { checkRateLimit, rateLimitExceededResponse, type RateLimitBucket } from "../security/rateLimit";
import { getGovernanceRuntime } from "../governance/runtime";
import { AiNotConfiguredError, AiUpstreamError } from "../ai/provider";
import { PersistenceError, persistAnalyzedProject, type PersistAnalysisInput } from "../governance/persistAnalysis";
import type { ProjectOwnerRef } from "../governance/projects";
import { enrichAnalysisComponents } from "./enrichment";
import { runAnalysis } from "./pipeline";
import { analyzeRequestSchema, analyzeResponseSchema } from "./schema";

/**
 * Phase 7: the analyzed project is owned by the signed-in user. Actor
 * resolution is best-effort here — in local (no-database) mode analysis has
 * historically worked without a session (demo/tests), and the persistence
 * layer decides whether an owner is mandatory: it is required in database
 * mode, where a missing owner fails the request loudly instead of silently
 * falling back to the local registry (the old `TASK_NOT_FOUND` root cause).
 */
/**
 * Phase 7: persisted task ids must be unique per analysis run. The pipeline
 * deliberately produces deterministic component ids (`stableId(prompt,
 * title)`), so analyzing the same prompt twice — for two different projects
 * or two different users — would otherwise collide on the `TaskComponent`
 * primary key / local registry key and silently move tasks between
 * projects. Suffixing the per-request id at the persistence boundary keeps
 * the pure pipeline deterministic while giving every persisted task its own
 * identity; the response carries the persisted ids, so approve/handoff
 * calls made with them resolve to exactly the right task.
 */
function withPersistedIds<T extends { id: string }>(components: readonly T[], requestId: string): T[] {
  const suffix = requestId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || "analysis";
  return components.map((component) => ({ ...component, id: `${component.id}-${suffix}` }));
}

async function resolveAnalysisOwner(req: Request): Promise<ProjectOwnerRef | undefined> {
  try {
    const resolution = await resolveActor(req);
    if (!resolution.ok) return undefined;
    return {
      id: resolution.actor.id,
      email: resolution.actor.email,
      ...(resolution.actor.name ? { name: resolution.actor.name } : {}),
    };
  } catch {
    return undefined;
  }
}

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

  const owner = await resolveAnalysisOwner(req);
  const persistInput = (components: PersistAnalysisInput["components"]): PersistAnalysisInput => ({
    projectId: parsed.data.projectId,
    projectName: parsed.data.projectName,
    prompt: parsed.data.prompt,
    components,
    ...(owner ? { owner } : {}),
  });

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
          const enrichedComponents = withPersistedIds(enrichAnalysisComponents(rawResult.components), rawResult.requestId);
          const persisted = await persistAnalyzedProject(runtime, persistInput(enrichedComponents));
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
            ...(err instanceof PersistenceError || err instanceof AiNotConfiguredError || err instanceof AiUpstreamError
              ? { code: err.code }
              : {}),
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
    const enrichedComponents = withPersistedIds(enrichAnalysisComponents(rawResult.components), rawResult.requestId);
    const persisted = await persistAnalyzedProject(runtime, persistInput(enrichedComponents));
    const validated = analyzeResponseSchema.parse({
      ...rawResult,
      projectId: persisted.projectId,
      persisted: persisted.persisted,
      components: enrichedComponents,
    });
    return NextResponse.json(validated);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      // Finalization: analysis requires a real AI key. Fail loudly (503)
      // instead of silently decomposing with a mock/heuristic.
      return NextResponse.json(
        { error: "AI is not configured", code: err.code, detail: err.message },
        { status: err.status },
      );
    }
    if (err instanceof AiUpstreamError) {
      return NextResponse.json(
        { error: "AI provider request failed", code: err.code, detail: err.message },
        { status: err.status },
      );
    }
    if (err instanceof PersistenceError) {
      // Phase 7: database-mode persistence failures fail loudly (401 when a
      // signed-in owner is required but missing, 500 for write failures) —
      // never a silent local fallback behind a 200.
      return NextResponse.json(
        { error: "Persistence failed", code: err.code, detail: err.message },
        { status: err.status },
      );
    }
    return NextResponse.json(
      {
        error: "Analysis failed",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  }
}
