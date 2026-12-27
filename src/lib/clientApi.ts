// Real browser API client for Risk-Aware AI Development.
//
// Typed calls to:
//   - POST /api/projects/analyze  (SSE streaming + JSON fallback)
//   - POST /api/tasks/[id]/approve
//   - POST /api/tasks/[id]/reject
//   - GET  /api/tasks/[id]/handoff
//   - GET  /api/projects/[id]/audit

import type { AnalysisResult, PipelineStage } from "@lib/risk/types";
import type { ActorRole, AuditReportClient, DecisionResponseClient } from "@/types/ui";

export interface ActorCredentials {
  email: string;
  role: ActorRole;
}

/**
 * Phase 6: the sandbox role selector and the `x-actor-*` identity headers are
 * DEV-ONLY. They are enabled only when the build sets
 * `NEXT_PUBLIC_ALLOW_DEV_IMPERSONATION=true`, and the server honours them only
 * with `ALLOW_DEV_IMPERSONATION=true` outside production. With a real session the
 * browser sends its session cookie instead and no identity headers.
 */
export function isDevImpersonationUiEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ALLOW_DEV_IMPERSONATION === "true";
}

export function actorHeaders(actor: ActorCredentials | undefined, extra: Record<string, string> = {}): HeadersInit {
  if (!actor || !isDevImpersonationUiEnabled()) return { ...extra };
  return {
    "x-actor-email": actor.email,
    "x-actor-role": actor.role,
    ...extra,
  };
}

/**
 * Plain-language message for a failed approve/reject call. A 403 is an
 * insufficient-role decision, not a crash, so it is explained instead of shown raw.
 */
export function describeGateError(error: unknown, role?: ActorRole): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403) {
      const who = role ? `The "${role}" role` : "Your role";
      return `Insufficient role: ${who} cannot approve or reject gated tasks. A security reviewer or admin must make this decision.`;
    }
    if (error.status === 401) {
      return "You are not signed in. Sign in as a security reviewer or admin to make this decision.";
    }
    if (error.code === "AI_NOT_CONFIGURED") {
      return "AI is not configured on the server. Set OPENAI_API_KEY (default AI_PROVIDER=kaya) and restart the server.";
    }
    return `${error.code ? `${error.code} (HTTP ${error.status}): ` : `HTTP ${error.status}: `}${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload: Record<string, unknown> | null;

  constructor(message: string, status: number, code?: string, payload: Record<string, unknown> | null = null) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text();
    if (!text.trim()) return null;
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface AnalyzeStreamResult {
  result: AnalysisResult;
  transport: "sse" | "json-fallback";
}

/**
 * Calls `POST /api/projects/analyze` requesting SSE (`Accept: text/event-stream`).
 * Streams live pipeline stages via `onStage`. If the response is non-SSE JSON
 * or streaming fails, falls back cleanly to JSON `POST /api/projects/analyze`.
 */
export async function analyzeProjectStream(
  input: { prompt: string; projectId?: string; projectName?: string },
  options: {
    onStage?: (stage: PipelineStage, transport: "sse" | "json-fallback") => void;
    signal?: AbortSignal;
    fetcher?: typeof fetch;
    simulateStageDelayMs?: number;
  } = {},
): Promise<AnalyzeStreamResult> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const payload = {
    prompt: input.prompt,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.projectName ? { projectName: input.projectName } : {}),
  };

  try {
    const response = await fetcher("/api/projects/analyze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: options.signal,
    });

    if (!response.ok) {
      const errorJson = await readJsonSafe(response);
      const issues = Array.isArray(errorJson?.issues) ? (errorJson?.issues as string[]).join("; ") : undefined;
      throw new ApiClientError(
        issues ?? (typeof errorJson?.error === "string" ? errorJson.error : `Analysis failed (HTTP ${response.status})`),
        response.status,
        typeof errorJson?.code === "string" ? errorJson.code : undefined,
        errorJson,
      );
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/event-stream") && response.body) {
      const parsed = await consumeSseAnalysisStream(response.body, (stage) =>
        options.onStage?.(stage, "sse"),
      );
      return { result: parsed, transport: "sse" };
    }

    // Server returned standard JSON even though SSE was requested — use it honestly.
    const json = (await readJsonSafe(response)) as AnalysisResult | null;
    if (!json || !Array.isArray(json.components)) {
      throw new ApiClientError("Unexpected response from /api/projects/analyze", 500);
    }
    for (const stage of json.stages ?? []) {
      options.onStage?.(stage, "json-fallback");
    }
    return { result: json, transport: "json-fallback" };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof ApiClientError) throw error;

    // Graceful fallback to standard JSON POST /api/projects/analyze.
    const fallbackRes = await fetcher("/api/projects/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
    const json = (await readJsonSafe(fallbackRes)) as (AnalysisResult & { error?: string; code?: string; issues?: string[] }) | null;
    if (!fallbackRes.ok || !json || !Array.isArray(json.components)) {
      throw new ApiClientError(
        json?.issues?.join("; ") ?? json?.error ?? `Analysis failed (HTTP ${fallbackRes.status})`,
        fallbackRes.status,
        json?.code,
        json as Record<string, unknown> | null,
      );
    }
    for (const stage of json.stages ?? []) {
      options.onStage?.(stage, "json-fallback");
      if (options.simulateStageDelayMs && options.simulateStageDelayMs > 0) {
        await new Promise((r) => setTimeout(r, options.simulateStageDelayMs));
      }
    }
    return { result: json, transport: "json-fallback" };
  }
}

async function consumeSseAnalysisStream(
  body: ReadableStream<Uint8Array>,
  onStage: (stage: PipelineStage) => void,
): Promise<AnalysisResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalResult: AnalysisResult | null = null;
  const streamErrors: Array<{ message: string; code?: string; status?: number }> = [];

  const processFrame = (rawFrame: string) => {
    const lines = rawFrame.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const dataStr = dataLines.join("\n");
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      return;
    }

    if (eventName === "stage" && parsed && typeof parsed === "object") {
      onStage(parsed as PipelineStage);
    } else if (eventName === "result" && parsed && typeof parsed === "object") {
      finalResult = parsed as AnalysisResult;
    } else if (eventName === "error" && parsed && typeof parsed === "object") {
      const errObj = parsed as { message?: string; code?: string };
      streamErrors.push({
        message: errObj.message ?? "Analysis stream reported an error",
        code: errObj.code,
        status: errObj.code === "AI_NOT_CONFIGURED" ? 503 : errObj.code === "AI_UPSTREAM_FAILED" ? 502 : undefined,
      });
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (frame.trim()) processFrame(frame);
      }
    }
    if (buffer.trim()) processFrame(buffer);
  } finally {
    reader.releaseLock();
  }

  const streamError = streamErrors[0];
  if (streamError) {
    throw new ApiClientError(streamError.message, streamError.status ?? 500, streamError.code);
  }
  if (!finalResult) throw new Error("Analysis SSE stream closed without a result event");
  return finalResult;
}

export async function submitGateDecisionApi(
  taskId: string,
  decision: "approve" | "reject",
  input: { selectedMitigations: string[]; rationale: string },
  actor: ActorCredentials,
  options: { fetcher?: typeof fetch } = {},
): Promise<DecisionResponseClient> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/tasks/${encodeURIComponent(taskId)}/${decision}`, {
    method: "POST",
    headers: actorHeaders(actor, { "Content-Type": "application/json" }),
    body: JSON.stringify(input),
  });

  const payload = (await readJsonSafe(response)) as (DecisionResponseClient & { error?: string; code?: string }) | null;
  if (!response.ok || !payload) {
    throw new ApiClientError(
      payload?.error ?? `Governance API rejected ${decision} (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return payload;
}

export async function fetchProjectAuditApi(
  projectId: string,
  actor: ActorCredentials,
  options: { format?: "json"; fetcher?: typeof fetch } = {},
): Promise<AuditReportClient> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/projects/${encodeURIComponent(projectId)}/audit`, {
    method: "GET",
    headers: actorHeaders(actor, { Accept: "application/json" }),
    cache: "no-store",
  });

  const payload = (await readJsonSafe(response)) as (AuditReportClient & { error?: string; code?: string }) | null;
  if (!response.ok || !payload) {
    throw new ApiClientError(
      payload?.error ?? `Audit fetch failed (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return payload;
}

export async function fetchProjectAuditCsvApi(
  projectId: string,
  actor: ActorCredentials,
  options: { fetcher?: typeof fetch } = {},
): Promise<string> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/projects/${encodeURIComponent(projectId)}/audit?format=csv`, {
    method: "GET",
    headers: actorHeaders(actor, { Accept: "text/csv" }),
    cache: "no-store",
  });
  const text = await response.text();
  if (!response.ok) {
    let msg = `Audit CSV export failed (HTTP ${response.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // keep default message
    }
    throw new ApiClientError(msg, response.status);
  }
  return text;
}

export interface HandoffPromptResponse {
  prompt: string;
  format: "markdown";
  tier: "LOW" | "MEDIUM" | "HIGH";
  ready: true;
}

/** GET /api/tasks/[id]/handoff. Throws ApiClientError (409 APPROVAL_REQUIRED) while a HIGH task is locked. */
export async function fetchHandoffPromptApi(taskId: string, options: { fetcher?: typeof fetch } = {}): Promise<HandoffPromptResponse> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/tasks/${encodeURIComponent(taskId)}/handoff`, {
    method: "GET",
    cache: "no-store",
  });
  const payload = (await readJsonSafe(response)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    const message = typeof payload?.error === "string" ? payload.error : `Failed to build the handoff prompt (HTTP ${response.status})`;
    const code = typeof payload?.code === "string" ? payload.code : undefined;
    throw new ApiClientError(message, response.status, code, payload);
  }
  return payload as unknown as HandoffPromptResponse;
}

// ---------------------------------------------------------------------------
// Phase P2: security-reviewer requests
// ---------------------------------------------------------------------------

export interface ReviewRequestClient {
  id: string;
  projectId: string;
  projectName: string | null;
  requesterId: string;
  requesterUsername: string | null;
  reviewerId: string | null;
  reviewerUsername: string;
  /** Phase P4: role of the addressed reviewer — a `developer` must opt in to accept. */
  reviewerRole?: "developer" | "security_reviewer" | "admin" | null;
  message: string | null;
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "CANCELLED";
  createdAt: string;
  respondedAt: string | null;
}

export interface CreateReviewerRequestResult {
  request: ReviewRequestClient;
  /** Phase P4: the addressed user's role and opt-in state (a developer must opt in first). */
  reviewerRole?: ReviewRequestClient["reviewerRole"];
  reviewerAvailableAsReviewer?: boolean;
  selfDesignated?: boolean;
}

/** POST /api/projects/[id]/reviewer-request — send (or self-designate) a reviewer ask. */
export async function createReviewerRequestApi(
  projectId: string,
  input: { reviewerUsername: string; message?: string },
  options: { fetcher?: typeof fetch } = {},
): Promise<ReviewRequestClient> {
  return (await createReviewerRequestFullApi(projectId, input, options)).request;
}

/** Same call, with the Phase P4 reviewer role/opt-in metadata. */
export async function createReviewerRequestFullApi(
  projectId: string,
  input: { reviewerUsername: string; message?: string },
  options: { fetcher?: typeof fetch } = {},
): Promise<CreateReviewerRequestResult> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/projects/${encodeURIComponent(projectId)}/reviewer-request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const payload = (await readJsonSafe(response)) as
    | {
        request?: ReviewRequestClient;
        reviewerRole?: ReviewRequestClient["reviewerRole"];
        reviewerAvailableAsReviewer?: boolean;
        selfDesignated?: boolean;
        error?: string;
        code?: string;
      }
    | null;
  if (!response.ok || !payload?.request) {
    throw new ApiClientError(
      payload?.error ?? `Could not send the reviewer request (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return {
    request: payload.request,
    reviewerRole: payload.reviewerRole ?? payload.request.reviewerRole ?? null,
    reviewerAvailableAsReviewer: payload.reviewerAvailableAsReviewer ?? false,
    selfDesignated: payload.selfDesignated ?? payload.request.status === "ACCEPTED",
  };
}

/** GET /api/reviewer-requests?status=pending — inbox rows + badge counts for the caller. */
export async function fetchReviewerRequestsApi(
  options: { status?: string; box?: "inbox" | "sent"; fetcher?: typeof fetch } = {},
): Promise<{ requests: ReviewRequestClient[]; pendingCount: number; badgeCount: number }> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const params = new URLSearchParams({
    status: options.status ?? "pending",
    ...(options.box ? { box: options.box } : {}),
  });
  const response = await fetcher(`/api/reviewer-requests?${params.toString()}`, { cache: "no-store" });
  const payload = (await readJsonSafe(response)) as
    | { requests?: ReviewRequestClient[]; pendingCount?: number; badgeCount?: number; error?: string; code?: string }
    | null;
  if (!response.ok || !payload) {
    throw new ApiClientError(
      payload?.error ?? `Could not load reviewer requests (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return { requests: payload.requests ?? [], pendingCount: payload.pendingCount ?? 0, badgeCount: payload.badgeCount ?? 0 };
}

/**
 * POST /api/reviewer-requests/[id]/accept|reject|cancel.
 *
 * Phase P4: an accept may carry the opt-in checkbox
 * (`body.availableAsReviewer = true`), which a developer MUST send.
 */
export async function respondReviewerRequestApi(
  requestId: string,
  action: "accept" | "reject" | "cancel",
  options: { fetcher?: typeof fetch; body?: Record<string, unknown> } = {},
): Promise<ReviewRequestClient> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher(`/api/reviewer-requests/${encodeURIComponent(requestId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const payload = (await readJsonSafe(response)) as { request?: ReviewRequestClient; error?: string; code?: string } | null;
  if (!response.ok || !payload?.request) {
    throw new ApiClientError(
      payload?.error ?? `Could not ${action} the reviewer request (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return payload.request;
}

// ---------------------------------------------------------------------------
// Phase P4: self-service profile (username + reviewer availability)
// ---------------------------------------------------------------------------

/** PUT /api/user/username — returns the stored (normalized) handle. */
export async function updateUsernameApi(
  username: string,
  options: { fetcher?: typeof fetch } = {},
): Promise<{ username: string }> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher("/api/user/username", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username }),
  });
  const payload = (await readJsonSafe(response)) as
    | { ok?: boolean; username?: string; error?: string; code?: string; issues?: string[] }
    | null;
  if (!response.ok || typeof payload?.username !== "string") {
    const message =
      payload?.error ??
      payload?.issues?.[0] ??
      `Could not change your username (HTTP ${response.status})`;
    throw new ApiClientError(message, response.status, payload?.code, payload as Record<string, unknown> | null);
  }
  return { username: payload.username };
}

/** PATCH /api/user/availability — the "available to act as security reviewer" toggle. */
export async function updateReviewerAvailabilityApi(
  availableAsReviewer: boolean,
  options: { fetcher?: typeof fetch } = {},
): Promise<{ availableAsReviewer: boolean }> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const response = await fetcher("/api/user/availability", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ availableAsReviewer }),
  });
  const payload = (await readJsonSafe(response)) as
    | { ok?: boolean; availableAsReviewer?: boolean; error?: string; code?: string }
    | null;
  if (!response.ok || typeof payload?.availableAsReviewer !== "boolean") {
    throw new ApiClientError(
      payload?.error ?? `Could not save your reviewer availability (HTTP ${response.status})`,
      response.status,
      payload?.code,
      payload as Record<string, unknown> | null,
    );
  }
  return { availableAsReviewer: payload.availableAsReviewer };
}
