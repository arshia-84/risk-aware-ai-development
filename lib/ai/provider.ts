// AI provider configuration + transport (finalization).
//
// The product has exactly two LLM call sites — requirement decomposition
// (`lib/risk/llm.ts`) and handoff-prompt generation (`lib/ai/llmHandoff.ts`) —
// and both go through here so the rules live in one place:
//
//   * A REAL API key is required in dev and production. OpenAI is the default
//     provider (`AI_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`);
//     Anthropic is the optional alternative (`AI_PROVIDER=anthropic`,
//     `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`).
//   * With no usable key the callers fail loudly with `AiNotConfiguredError`
//     (HTTP 503 `AI_NOT_CONFIGURED`) — there is NO silent mock/heuristic
//     fallback outside tests.
//   * A deterministic mock exists ONLY for tests: it is honoured when BOTH
//     `ALLOW_MOCK_AI=true` AND `NODE_ENV=test`. In dev/production the flags
//     are ignored.

export type AiProviderId = "openai" | "anthropic";

export interface AiConfig {
  provider: AiProviderId;
  /** The resolved API key, or null when unset/placeholder. */
  apiKey: string | null;
  model: string;
  /** True when a real key for the selected provider is configured. */
  configured: boolean;
}

/** Raised when no AI provider key is configured (and the test mock is off). */
export class AiNotConfiguredError extends Error {
  readonly code = "AI_NOT_CONFIGURED";
  readonly status = 503;
  constructor(message?: string) {
    super(
      message ??
        "AI is not configured. Set OPENAI_API_KEY (default provider) or AI_PROVIDER=anthropic with ANTHROPIC_API_KEY, then restart the server.",
    );
    this.name = "AiNotConfiguredError";
  }
}

/** Raised when the configured provider call fails (network, HTTP, bad payload). */
export class AiUpstreamError extends Error {
  readonly code = "AI_UPSTREAM_FAILED";
  readonly status = 502;
  constructor(message: string) {
    super(message);
    this.name = "AiUpstreamError";
  }
}

function usableKey(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  // Template placeholders from .env.example must never be treated as real keys.
  if (/placeholder/i.test(trimmed)) return null;
  return trimmed;
}

export function resolveAiProvider(env: Record<string, string | undefined> = process.env): AiProviderId {
  return (env.AI_PROVIDER ?? "").trim().toLowerCase() === "anthropic" ? "anthropic" : "openai";
}

export function getAiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const provider = resolveAiProvider(env);
  if (provider === "anthropic") {
    const apiKey = usableKey(env.ANTHROPIC_API_KEY);
    return {
      provider,
      apiKey,
      model: env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5",
      configured: apiKey !== null,
    };
  }
  const apiKey = usableKey(env.OPENAI_API_KEY);
  return {
    provider,
    apiKey,
    model: env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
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
  mockEnabled: boolean;
} {
  const config = getAiConfig(env);
  return {
    configured: config.configured,
    provider: config.provider,
    model: config.model,
    mockEnabled: isMockAiEnabled(env),
  };
}

export interface AiChatOptions {
  system: string;
  user: string;
  /** Ask the provider for a JSON object response (OpenAI json mode). */
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Injectable fetch for tests; defaults to globalThis.fetch. */
  fetchFn?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 60_000;

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

async function callOpenAi(config: AiConfig, options: AiChatOptions, signal: AbortSignal): Promise<string> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const res = await fetcher("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    signal,
    body: JSON.stringify({
      model: config.model,
      ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
      temperature: options.temperature ?? 0.2,
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    }),
  });
  if (!res.ok) throw new AiUpstreamError(`OpenAI request failed: HTTP ${res.status}`);
  const data = (await res.json().catch(() => null)) as
    | { choices?: Array<{ message?: { content?: string } }> }
    | null;
  const content = data?.choices?.[0]?.message?.content;
  if (!content || !content.trim()) throw new AiUpstreamError("OpenAI returned no message content");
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
  if (!res.ok) throw new AiUpstreamError(`Anthropic request failed: HTTP ${res.status}`);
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

/**
 * Single LLM chat call through the configured provider.
 * Throws AiNotConfiguredError when no real key is set, AiUpstreamError when
 * the provider call fails. Callers handle the test-only mock themselves
 * (see `isMockAiEnabled`) before calling this.
 */
export async function aiChatText(options: AiChatOptions): Promise<string> {
  const env = options.env ?? process.env;
  const config = getAiConfig(env);
  if (!config.configured || !config.apiKey) throw new AiNotConfiguredError();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const raw =
      config.provider === "anthropic"
        ? await callAnthropic(config, options, controller.signal)
        : await callOpenAi(config, options, controller.signal);
    return options.jsonMode ? stripJsonFences(raw) : raw;
  } catch (error) {
    if (error instanceof AiNotConfiguredError || error instanceof AiUpstreamError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new AiUpstreamError(`${config.provider === "anthropic" ? "Anthropic" : "OpenAI"} request failed: ${detail}`);
  } finally {
    clearTimeout(timer);
  }
}
