// AI provider configuration + transport (finalization).
//
// The product has exactly two LLM call sites — requirement decomposition
// (`lib/risk/llm.ts`) and handoff-prompt generation (`lib/ai/llmHandoff.ts`) —
// and both go through here so the rules live in one place:
//
//   * A REAL API key is required in dev and production. Kaya AI is the
//     default provider (`AI_PROVIDER=kaya`) — an Iranian OpenAI-compatible
//     gateway (`https://kayaai.ir/api`). It shares the OpenAI transport:
//     `OPENAI_API_KEY` (Bearer auth) + `OPENAI_BASE_URL` (default
//     https://kayaai.ir/api) + `OPENAI_MODEL` (default
//     deepseek/deepseek-v4-flash). Plain OpenAI (`AI_PROVIDER=openai`,
//     `OPENAI_API_KEY`) and Google Gemini (`AI_PROVIDER=gemini`,
//     `GEMINI_API_KEY`) and Anthropic (`AI_PROVIDER=anthropic`) remain
//     supported alternatives.
//     When `AI_PROVIDER` is unset the provider is auto-selected: `openai`
//     (covers kaya/openai) if `OPENAI_API_KEY` is set, otherwise `gemini` if
//     `GEMINI_API_KEY` is set, otherwise `anthropic` if `ANTHROPIC_API_KEY`
//     is set; with no usable key at all it defaults to `kaya` (unconfigured).
//   * With no usable key the callers fail loudly with `AiNotConfiguredError`
//     (HTTP 503 `AI_NOT_CONFIGURED`) — there is NO silent mock/heuristic
//     fallback outside tests, and no silent cross-provider fallback: selecting
//     `AI_PROVIDER=kaya` without `OPENAI_API_KEY` fails even when a Gemini
//     key happens to be present.
//   * A deterministic mock exists ONLY for tests: it is honoured when BOTH
//     `ALLOW_MOCK_AI=true` AND `NODE_ENV=test`. In dev/production the flags
//     are ignored.
//   * All providers are called with native `fetch` (no Node-only SDKs), so the
//     same code runs on Node.js and on Cloudflare Workers (`nodejs_compat`).
//   * Provider HTTP failures surface clear error codes instead of generic
//     500s: 401/403 → `AI_AUTH_ERROR`, 429 → `AI_RATE_LIMITED`,
//     timeout (AbortError/TimeoutError after the 90s default
//     `AbortSignal.timeout`) → `AI_TIMEOUT`, 5xx → `AI_REQUEST_FAILED`
//     (all HTTP 502 from this process).

export type AiProviderId = "kaya" | "openai" | "gemini" | "anthropic";

/** Machine-readable AI failure codes surfaced to API clients. */
export type AiErrorCode =
  | "AI_NOT_CONFIGURED"
  | "AI_AUTH_ERROR"
  | "AI_RATE_LIMITED"
  | "AI_TIMEOUT"
  | "AI_REQUEST_FAILED"
  | "AI_UPSTREAM_FAILED";

export interface AiConfig {
  provider: AiProviderId;
  /** The resolved API key, or null when unset/placeholder. */
  apiKey: string | null;
  model: string;
  /** Provider endpoint base (kaya/openai/gemini only; undefined for anthropic). */
  baseUrl?: string;
  /** True when a real key for the selected provider is configured. */
  configured: boolean;
}

export const GEMINI_DEFAULT_MODEL = "gemini-4-hydrogen";
export const GEMINI_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

/** Kaya AI — Iranian OpenAI-compatible gateway (default provider). */
export const KAYA_DEFAULT_BASE_URL = "https://kayaai.ir/api";
export const KAYA_DEFAULT_MODEL = "deepseek/deepseek-v4-flash";

/** Conventional OpenAI base URL (the `/v1` segment lives here, not in the path joiner). */
export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

/** Raised when no AI provider key is configured (and the test mock is off). */
export class AiNotConfiguredError extends Error {
  readonly code = "AI_NOT_CONFIGURED";
  readonly status = 503;
  constructor(message?: string) {
    super(
      message ??
        "AI is not configured. Set OPENAI_API_KEY (default provider, AI_PROVIDER=kaya) or AI_PROVIDER=gemini with GEMINI_API_KEY, then restart the server.",
    );
    this.name = "AiNotConfiguredError";
  }
}

/** Raised when the configured provider call fails (network, HTTP, bad payload). */
export class AiUpstreamError extends Error {
  readonly code: AiErrorCode;
  readonly status = 502;
  constructor(message: string, code: AiErrorCode = "AI_UPSTREAM_FAILED") {
    super(message);
    this.name = "AiUpstreamError";
    this.code = code;
  }
}

function usableKey(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  // Template placeholders from .env.example must never be treated as real keys.
  if (/placeholder|replace[-_]?me|\.\.\.$/i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Resolves the active provider. An explicit `AI_PROVIDER` (kaya | openai |
 * gemini | anthropic) always wins — there is no silent fallback to another
 * provider when the selected one is unconfigured. When unset, auto-select:
 * `openai` (covers the kaya/openai OpenAI-compatible path) if
 * `OPENAI_API_KEY` is set, otherwise `gemini` if `GEMINI_API_KEY` is set,
 * otherwise `anthropic` if `ANTHROPIC_API_KEY` is set. With no usable key at
 * all, defaults to `kaya` (unconfigured) so the failure message points at
 * the primary provider.
 */
export function resolveAiProvider(env: Record<string, string | undefined> = process.env): AiProviderId {
  const explicit = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  if (explicit === "kaya" || explicit === "openai" || explicit === "gemini" || explicit === "anthropic") {
    return explicit;
  }
  if (usableKey(env.OPENAI_API_KEY)) return "openai";
  if (usableKey(env.GEMINI_API_KEY)) return "gemini";
  if (usableKey(env.ANTHROPIC_API_KEY)) return "anthropic";
  return "kaya";
}

export function getAiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const provider = resolveAiProvider(env);
  if (provider === "kaya" || provider === "openai") {
    const apiKey = usableKey(env.OPENAI_API_KEY);
    const defaultBase = provider === "kaya" ? KAYA_DEFAULT_BASE_URL : OPENAI_DEFAULT_BASE_URL;
    const defaultModel = provider === "kaya" ? KAYA_DEFAULT_MODEL : "gpt-4o-mini";
    return {
      provider,
      apiKey,
      model: env.OPENAI_MODEL?.trim() || defaultModel,
      baseUrl: env.OPENAI_BASE_URL?.trim() || defaultBase,
      configured: apiKey !== null,
    };
  }
  if (provider === "gemini") {
    const apiKey = usableKey(env.GEMINI_API_KEY);
    return {
      provider,
      apiKey,
      model: env.GEMINI_MODEL?.trim() || GEMINI_DEFAULT_MODEL,
      baseUrl: env.GEMINI_BASE_URL?.trim() || GEMINI_DEFAULT_BASE_URL,
      configured: apiKey !== null,
    };
  }
  const apiKey = usableKey(env.ANTHROPIC_API_KEY);
  return {
    provider,
    apiKey,
    model: env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5",
    configured: apiKey !== null,
  };
}

/**
 * The deterministic mock LLM is available ONLY in tests: both flags must be
 * set. Vitest sets NODE_ENV=test; the test setup sets ALLOW_MOCK_AI=true.
 */
export function isMockAiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.ALLOW_MOCK_AI ?? "").trim().toLowerCase() === "true" && (env.NODE_ENV ?? "").trim() === "test";
}

/** Secret-free status snapshot for /api/health. */
export function getAiStatus(env: Record<string, string | undefined> = process.env): {
  configured: boolean;
  provider: AiProviderId;
  model: string;
  /** Whether the active provider has a (non-empty) base URL configured. */
  baseUrlPresent: boolean;
  mockEnabled: boolean;
} {
  const config = getAiConfig(env);
  return {
    configured: config.configured,
    provider: config.provider,
    model: config.model,
    baseUrlPresent: Boolean(config.baseUrl),
    mockEnabled: isMockAiEnabled(env),
  };
}

export interface AiChatOptions {
  system: string;
  user: string;
  /** Ask the provider for a JSON object response (OpenAI json mode; strict-JSON instruction otherwise). */
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Injectable fetch for tests; defaults to globalThis.fetch. */
  fetchFn?: typeof fetch;
}

/**
 * Default request timeout (ms) handed to `AbortSignal.timeout(...)`.
 *
 * Kaya AI (the default provider) fronts slower DeepSeek generation behind a
 * gateway, which routinely exceeds the previous 25s budget, so the Kaya AI
 * request timeout is 90s. Providers that time out are mapped to AI_TIMEOUT.
 */
export const KAYA_TIMEOUT_MS = 90_000;
export const DEFAULT_TIMEOUT_MS = KAYA_TIMEOUT_MS;

/**
 * Minimum output budget for JSON-mode (decomposition) calls. DeepSeek
 * truncates long JSON responses when max_tokens is too small, which yields
 * invalid JSON; 4096 gives the model room to finish the object.
 */
const MIN_JSON_MODE_TOKENS = 4096;

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

const PROVIDER_LABEL: Record<AiProviderId, string> = {
  kaya: "Kaya AI",
  openai: "OpenAI",
  gemini: "Gemini",
  anthropic: "Anthropic",
};

/**
 * Joins a provider base URL with the chat completions path, producing exactly
 * `${baseUrl}/chat/completions` with no double slashes and without injecting a
 * `/v1` segment (the `/v1` belongs to the OpenAI default base URL only).
 */
function completionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return `${trimmed}/chat/completions`;
}

/**
 * Maps a non-2xx provider response to a clear, machine-readable error code:
 * 401/403 → AI_AUTH_ERROR, 429 → AI_RATE_LIMITED, 5xx → AI_REQUEST_FAILED,
 * anything else → AI_UPSTREAM_FAILED. Always throws.
 */
function throwForProviderStatus(provider: AiProviderId, status: number): never {
  const label = PROVIDER_LABEL[provider];
  if (status === 401 || status === 403) {
    throw new AiUpstreamError(
      `${label} authentication failed (HTTP ${status}). Check the configured API key.`,
      "AI_AUTH_ERROR",
    );
  }
  if (status === 429) {
    throw new AiUpstreamError(`${label} rate limit exceeded (HTTP 429). Retry later.`, "AI_RATE_LIMITED");
  }
  if (status >= 500) {
    throw new AiUpstreamError(`${label} request failed: HTTP ${status}`, "AI_REQUEST_FAILED");
  }
  throw new AiUpstreamError(`${label} request failed: HTTP ${status}`);
}

/** True for abort/timeout errors surfaced when the request signal fires. */
function isAbortError(error: unknown, depth = 0): boolean {
  if (typeof error === "string") return /abort|timeout/i.test(error);
  if (!error || typeof error !== "object" || depth > 3) return false;
  const candidate = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
  if (candidate.name === "AbortError" || candidate.name === "TimeoutError") return true;
  // Legacy DOMException abort code (20) and Node's `ABORT_ERR`.
  if (candidate.code === 20 || candidate.code === "ABORT_ERR") return true;
  const message = typeof candidate.message === "string" ? candidate.message : "";
  if (/abort|timed?\s*out|timeout/i.test(message)) return true;
  // Some fetch implementations wrap the abort reason (e.g. in `cause`).
  return candidate.cause !== undefined && candidate.cause !== error && isAbortError(candidate.cause, depth + 1);
}

// ── Gemini (Interactions API) ───────────────────────────────────────────────
// POST { model, input } to GEMINI_BASE_URL with the `x-goog-api-key` header.
// The Interactions API has no OpenAI-style `response_format`, so jsonMode is
// expressed as a strict-JSON instruction inside the prompt text.

function textFromParts(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const texts: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.trim()) texts.push(item);
    } else if (item && typeof item === "object") {
      const text = (item as Record<string, unknown>).text;
      if (typeof text === "string" && text.trim()) texts.push(text);
    }
  }
  return texts.length ? texts.join("\n") : null;
}

/**
 * Defensively extracts the final text from the possible Gemini response
 * shapes: `output_text`, `output` (string / parts array / wrapping object),
 * `candidates[0].content.parts[].text`, and `text`.
 */
function extractGeminiText(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  for (const key of ["output_text", "text"] as const) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  const output = obj.output;
  if (typeof output === "string" && output.trim()) return output;
  if (Array.isArray(output)) {
    const fromArray = textFromParts(output);
    if (fromArray) return fromArray;
  } else if (output && typeof output === "object") {
    const rec = output as Record<string, unknown>;
    if (typeof rec.text === "string" && rec.text.trim()) return rec.text;
    const fromNested = textFromParts(rec.content ?? rec.parts);
    if (fromNested) return fromNested;
  }
  const candidates = obj.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const first = candidates[0] as Record<string, unknown> | undefined;
    const content = first?.content;
    if (content && typeof content === "object") {
      const rec = content as Record<string, unknown>;
      const fromParts = textFromParts(rec.parts);
      if (fromParts) return fromParts;
      if (typeof rec.text === "string" && rec.text.trim()) return rec.text;
    }
  }
  return null;
}

async function callGemini(config: AiConfig, options: AiChatOptions, signal: AbortSignal): Promise<string> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const jsonInstruction = options.jsonMode
    ? "\n\nRespond with ONLY a valid JSON object. No prose, no markdown fences."
    : "";
  const input = `${options.system}\n\n${options.user}${jsonInstruction}`;
  const res = await fetcher(config.baseUrl ?? GEMINI_DEFAULT_BASE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": config.apiKey ?? "",
    },
    signal,
    body: JSON.stringify({ model: config.model, input }),
  });
  if (!res.ok) throwForProviderStatus("gemini", res.status);
  const data = (await res.json().catch(() => null)) as unknown;
  const text = extractGeminiText(data);
  if (!text || !text.trim()) throw new AiUpstreamError("Gemini returned no text content");
  return text;
}

// ── OpenAI-compatible (Kaya AI + OpenAI) ────────────────────────────────────
// POST { model, messages, ... } to `${baseUrl}/chat/completions` with the
// `Authorization: Bearer` header. Kaya AI is an OpenAI-compatible gateway, so
// the same transport serves both `AI_PROVIDER=kaya` (base URL
// https://kayaai.ir/api, model deepseek/deepseek-v4-flash) and
// `AI_PROVIDER=openai` (base URL https://api.openai.com/v1).

async function callOpenAiCompatible(config: AiConfig, options: AiChatOptions, signal: AbortSignal): Promise<string> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const baseUrl = config.baseUrl ?? (config.provider === "kaya" ? KAYA_DEFAULT_BASE_URL : OPENAI_DEFAULT_BASE_URL);
  const url = completionsUrl(baseUrl);
  const res = await fetcher(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    signal,
    body: JSON.stringify({
      model: config.model,
      // JSON mode (decomposition): ask DeepSeek/Kaya for a JSON object and
      // guarantee a large enough output budget so the response is not truncated
      // mid-object (truncated JSON is the failure mode this guards against).
      ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
      temperature: options.temperature ?? 0.2,
      ...(options.maxTokens !== undefined || options.jsonMode
        ? { max_tokens: Math.max(options.maxTokens ?? 0, MIN_JSON_MODE_TOKENS) }
        : {}),
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    }),
  });
  if (!res.ok) throwForProviderStatus(config.provider, res.status);
  const data = (await res.json().catch(() => null)) as
    | { choices?: Array<{ message?: { content?: string } }> }
    | null;
  const content = data?.choices?.[0]?.message?.content;
  if (!content || !content.trim()) throw new AiUpstreamError("Provider returned no message content");
  return content;
}

async function callAnthropic(config: AiConfig, options: AiChatOptions, signal: AbortSignal): Promise<string> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const instruction = options.jsonMode
    ? "\n\nRespond with ONLY a valid JSON object. No prose, no markdown fences."
    : "";
  const res = await fetcher("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey ?? "",
      "anthropic-version": "2023-06-01",
    },
    signal,
    body: JSON.stringify({
      model: config.model,
      max_tokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.2,
      system: options.system,
      messages: [{ role: "user", content: `${options.user}${instruction}` }],
    }),
  });
  if (!res.ok) throwForProviderStatus("anthropic", res.status);
  const data = (await res.json().catch(() => null)) as
    | { content?: Array<{ type?: string; text?: string }> }
    | null;
  const text = (data?.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .trim();
  if (!text) throw new AiUpstreamError("Anthropic returned no text content");
  return text;
}

function notConfiguredMessage(provider: AiProviderId): string {
  switch (provider) {
    case "kaya":
      return "AI is not configured. Set OPENAI_API_KEY (AI_PROVIDER=kaya) and restart the server.";
    case "gemini":
      return "AI is not configured. Set GEMINI_API_KEY (AI_PROVIDER=gemini) and restart the server.";
    case "anthropic":
      return "AI is not configured. Set ANTHROPIC_API_KEY (AI_PROVIDER=anthropic) and restart the server.";
    case "openai":
      return "AI is not configured. Set OPENAI_API_KEY (AI_PROVIDER=openai) and restart the server.";
  }
}

/**
 * Single LLM chat call through the configured provider.
 * Throws AiNotConfiguredError when no real key is set, AiUpstreamError when
 * the provider call fails. Callers handle the test-only mock themselves
 * (see `isMockAiEnabled`) before calling this.
 */
export async function aiChatText(options: AiChatOptions): Promise<string> {
  const env = options.env ?? process.env;
  const config = getAiConfig(env);
  if (!config.configured || !config.apiKey) throw new AiNotConfiguredError(notConfiguredMessage(config.provider));

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const raw =
      config.provider === "gemini"
        ? await callGemini(config, options, signal)
        : config.provider === "anthropic"
          ? await callAnthropic(config, options, signal)
          : await callOpenAiCompatible(config, options, signal);
    return options.jsonMode ? stripJsonFences(raw) : raw;
  } catch (error) {
    if (error instanceof AiNotConfiguredError || error instanceof AiUpstreamError) throw error;
    if (isAbortError(error) || signal.aborted) {
      throw new AiUpstreamError(
        `${PROVIDER_LABEL[config.provider]} request timed out after ${timeoutMs}ms (AI_TIMEOUT). ` +
          "The provider did not respond within the timeout; retry the request.",
        "AI_TIMEOUT",
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new AiUpstreamError(`${PROVIDER_LABEL[config.provider]} request failed: ${detail}`);
  }
}
