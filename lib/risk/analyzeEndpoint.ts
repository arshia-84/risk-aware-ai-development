// Shared request handler for `POST /api/projects/analyze` (JSON + SSE)
// and `POST /api/projects/analyze/stream` (SSE).

import { NextResponse } from "next/server";
import { resolveActor } from "../auth/actor";
import type { Role } from "../auth/rbac";
import { checkRateLimit, rateLimitExceededResponse, type RateLimitBucket } from "../security/rateLimit";
import { getGovernanceRuntime, resolveProjectRepository, type GovernanceRuntime } from "../governance/runtime";
import { AiNotConfiguredError, AiUpstreamError } from "../ai/provider";
import { PersistenceError, persistAnalyzedProject, type PersistAnalysisInput } from "../governance/persistAnalysis";
import {
  isAnalyzed as isProjectAnalyzed,
  matchesOwner,
  type GovernanceProjectRepository,
  type ProjectOwnerRef,
  type ProjectRecord,
} from "../governance/projects";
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

interface AnalysisActor extends ProjectOwnerRef {
  role: Role;
}

async function resolveAnalysisActor(req: Request): Promise<AnalysisActor | undefined> {
  try {
    const resolution = await resolveActor(req);
    if (!resolution.ok) return undefined;
    return {
      id: resolution.actor.id,
      email: resolution.actor.email,
      role: resolution.actor.role,
      ...(resolution.actor.name ? { name: resolution.actor.name } : {}),
    };
  } catch {
    return undefined;
  }
}

interface AnalyzeGuardResult {
  /** Set when the request must be refused (returned as-is to the client). */
  response?: Response;
  repository: GovernanceProjectRepository | null;
}

/**
 * Phase P1 — the no-re-analysis guard.
 *
 * Analysis is a one-time, explicitly user-triggered operation:
 *   * an ANALYZED project is refused with 409 ALREADY_ANALYZED; the body
 *     carries the project id, the analysis status and the original
 *     `analyzedAt`, so the UI can point at the saved results instead of
 *     re-running the engine;
 *   * `force: true` re-runs it, but ONLY for an admin actor;
 *   * another user's project is invisible (404) so ids stay unenumerable.
 *
 * Runs before the pipeline for BOTH the JSON and the SSE paths, so a refetch,
 * refresh or revisit can never start an analysis on its own.
 */
async function guardAgainstReanalysis(
  runtime: GovernanceRuntime | null,
  projectId: string | undefined,
  actor: AnalysisActor | undefined,
  force: boolean,
): Promise<AnalyzeGuardResult> {
  if (!projectId || !runtime) return { repository: null };

  let repository: GovernanceProjectRepository;
  try {
    repository = resolveProjectRepository(runtime);
  } catch {
    return { repository: null };
  }

  const existing: ProjectRecord | null = await repository.getById(projectId).catch(() => null);
  if (!existing) return { repository };

  if (actor && !matchesOwner(existing.ownerId, existing.ownerEmail, actor) && actor.role !== "admin") {
    return {
      repository,
      response: NextResponse.json(
        { error: `Project "${projectId}" was not found.`, code: "PROJECT_NOT_FOUND" },
        { status: 404 },
      ),
    };
  }

  if (!isProjectAnalyzed(existing)) return { repository };

  const adminForce = force && actor?.role === "admin";
  if (!adminForce) {
    return {
      repository,
      response: NextResponse.json(
        {
          error: `Project "${projectId}" has already been analyzed. Analysis never re-runs automatically; open the project to see the saved results.`,
          code: "ALREADY_ANALYZED",
          projectId: existing.id,
          analysisStatus: existing.analysisStatus,
          analyzedAt: existing.analyzedAt,
          forceRefused: force && actor?.role !== "admin" ? "ADMIN_ONLY" : undefined,
        },
        { status: 409 },
      ),
    };
  }
  return { repository };
}

/** Phase P1: stamp `FAILED` on the project after a failed attempt (best-effort). */
async function recordAnalysisFailure(
  repository: GovernanceProjectRepository | null,
  projectId: string | undefined,
): Promise<void> {
  if (!repository?.markAnalysisFailed || !projectId) return;
  await repository.markAnalysisFailed(projectId).catch(() => undefined);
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

  const actor = await resolveAnalysisActor(req);
  const owner: ProjectOwnerRef | undefined = actor
    ? { id: actor.id, email: actor.email, ...(actor.name ? { name: actor.name } : {}) }
    : undefined;
  const persistInput = (components: PersistAnalysisInput["components"]): PersistAnalysisInput => ({
    projectId: parsed.data.projectId,
    projectName: parsed.data.projectName,
    prompt: parsed.data.prompt,
    components,
    ...(owner ? { owner } : {}),
  });

  const runtime = await getGovernanceRuntime().catch(() => null);
  // Phase P1: no re-analysis. Refused before the pipeline runs (409) so a
  // refresh/revisit can never trigger a second analysis.
  const guard = await guardAgainstReanalysis(runtime, parsed.data.projectId, actor, parsed.data.force === true);
  if (guard.response) return guard.response;

  const useSse = wantsSseResponse(req, parsed.data.stream, options.forceSse);

  if (useSse) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data?: unknown) => {
          controller.enqueue(formatSseEvent(event, data));
        };
        try {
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
          await recordAnalysisFailure(guard.repository, parsed.data.projectId);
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
    await recordAnalysisFailure(guard.repository, parsed.data.projectId);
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
