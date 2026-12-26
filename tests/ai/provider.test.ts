import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiNotConfiguredError,
  AiUpstreamError,
  aiChatText,
  getAiConfig,
  getAiStatus,
  isMockAiEnabled,
  resolveAiProvider,
} from "@lib/ai/provider";

const baseEnv = (overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
  NODE_ENV: "production",
  ...overrides,
});

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

describe("getAiConfig", () => {
  it("auto-selects Gemini when GEMINI_API_KEY is set (default model gemini-4-hydrogen)", () => {
    const config = getAiConfig(baseEnv({ GEMINI_API_KEY: "gemini-real-key" }));
    expect(config.provider).toBe("gemini");
    expect(config.model).toBe("gemini-4-hydrogen");
    expect(config.baseUrl).toBe(GEMINI_URL);
    expect(config.configured).toBe(true);
  });

  it("honours GEMINI_MODEL and GEMINI_BASE_URL", () => {
    const config = getAiConfig(
      baseEnv({
        GEMINI_API_KEY: "gemini-real-key",
        GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_BASE_URL: "https://proxy.example.com/interactions",
      }),
    );
    expect(config.model).toBe("gemini-4-hydrogen");
    expect(config.baseUrl).toBe("https://proxy.example.com/interactions");
  });

  it("auto-selects OpenAI when only OPENAI_API_KEY is set", () => {
    const config = getAiConfig(baseEnv({ OPENAI_API_KEY: "sk-real" }));
    expect(config.provider).toBe("openai");
    expect(config.model).toBe("gpt-4o-mini");
    expect(config.configured).toBe(true);
  });

  it("honours OPENAI_MODEL", () => {
    expect(getAiConfig(baseEnv({ OPENAI_API_KEY: "sk-real", OPENAI_MODEL: "gpt-5-mini" })).model).toBe("gpt-5-mini");
  });

  it("treats missing/placeholder keys as unconfigured", () => {
    expect(getAiConfig(baseEnv({})).configured).toBe(false);
    expect(getAiConfig(baseEnv({ GEMINI_API_KEY: "" })).configured).toBe(false);
    expect(getAiConfig(baseEnv({ GEMINI_API_KEY: "your-gemini-api-key-placeholder" })).configured).toBe(false);
    expect(getAiConfig(baseEnv({ OPENAI_API_KEY: "sk-placeholder-replace-me" })).configured).toBe(false);
    expect(getAiConfig(baseEnv({ OPENAI_API_KEY: "sk-llm-..." })).configured).toBe(false);
    expect(getAiConfig(baseEnv({ OPENAI_API_KEY: "sk-llm-replace-me" })).configured).toBe(false);
  });

  it("selects Anthropic via AI_PROVIDER=anthropic", () => {
    const config = getAiConfig(
      baseEnv({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-real", ANTHROPIC_MODEL: "claude-sonnet-4-5" }),
    );
    expect(config.provider).toBe("anthropic");
    expect(config.model).toBe("claude-sonnet-4-5");
    expect(config.configured).toBe(true);
    // An OpenAI key alone does not configure the Anthropic provider.
    expect(getAiConfig(baseEnv({ AI_PROVIDER: "anthropic", OPENAI_API_KEY: "sk-real" })).configured).toBe(false);
  });

  it("never silently falls back: AI_PROVIDER=gemini without GEMINI_API_KEY is unconfigured even with an OpenAI key", () => {
    const config = getAiConfig(baseEnv({ AI_PROVIDER: "gemini", OPENAI_API_KEY: "sk-real" }));
    expect(config.provider).toBe("gemini");
    expect(config.configured).toBe(false);
  });
});

describe("resolveAiProvider", () => {
  it("prefers an explicit AI_PROVIDER over auto-selection", () => {
    expect(resolveAiProvider(baseEnv({ AI_PROVIDER: "openai", GEMINI_API_KEY: "g" }))).toBe("openai");
    expect(resolveAiProvider(baseEnv({ AI_PROVIDER: "anthropic", GEMINI_API_KEY: "g" }))).toBe("anthropic");
    expect(resolveAiProvider(baseEnv({ AI_PROVIDER: "gemini", OPENAI_API_KEY: "sk" }))).toBe("gemini");
  });

  it("auto-selects openai (kaya/openai path) > gemini > anthropic by available key", () => {
    // OpenAI-compatible path (covers kaya) takes precedence over Gemini.
    expect(resolveAiProvider(baseEnv({ GEMINI_API_KEY: "g", OPENAI_API_KEY: "sk" }))).toBe("openai");
    expect(resolveAiProvider(baseEnv({ OPENAI_API_KEY: "sk", ANTHROPIC_API_KEY: "sk-ant" }))).toBe("openai");
    expect(resolveAiProvider(baseEnv({ GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "sk-ant" }))).toBe("gemini");
    expect(resolveAiProvider(baseEnv({ ANTHROPIC_API_KEY: "sk-ant" }))).toBe("anthropic");
    // With no usable key the default is now kaya (the default provider).
    expect(resolveAiProvider(baseEnv({}))).toBe("kaya");
  });
});

describe("isMockAiEnabled — test-only gate", () => {
  it("requires BOTH ALLOW_MOCK_AI=true AND NODE_ENV=test", () => {
    expect(isMockAiEnabled(baseEnv({ ALLOW_MOCK_AI: "true", NODE_ENV: "test" }))).toBe(true);
    expect(isMockAiEnabled(baseEnv({ ALLOW_MOCK_AI: "true", NODE_ENV: "production" }))).toBe(false);
    expect(isMockAiEnabled(baseEnv({ ALLOW_MOCK_AI: "true", NODE_ENV: "development" }))).toBe(false);
    expect(isMockAiEnabled(baseEnv({ NODE_ENV: "test" }))).toBe(false);
    expect(isMockAiEnabled(baseEnv({ ALLOW_MOCK_AI: "false", NODE_ENV: "test" }))).toBe(false);
  });
});

describe("aiChatText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws AiNotConfiguredError (503) without a key", async () => {
    await expect(aiChatText({ system: "s", user: "u", env: baseEnv({}) })).rejects.toBeInstanceOf(
      AiNotConfiguredError,
    );
    await aiChatText({ system: "s", user: "u", env: baseEnv({}) }).catch((error: unknown) => {
      expect((error as AiNotConfiguredError).code).toBe("AI_NOT_CONFIGURED");
      expect((error as AiNotConfiguredError).status).toBe(503);
    });
  });

  it("throws AiNotConfiguredError (503) when AI_PROVIDER=gemini but GEMINI_API_KEY is missing — no OpenAI fallback", async () => {
    await expect(
      aiChatText({
        system: "s",
        user: "u",
        env: baseEnv({ AI_PROVIDER: "gemini", OPENAI_API_KEY: "sk-real" }),
      }),
    ).rejects.toBeInstanceOf(AiNotConfiguredError);
  });

  it("calls Gemini Interactions API with x-goog-api-key and { model, input } body", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ output_text: "{\"ok\":true}" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      jsonMode: true,
      env: baseEnv({ GEMINI_API_KEY: "gemini-test-key" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe("{\"ok\":true}");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GEMINI_URL);
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gemini-test-key");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(String(init.body)) as { model: string; input: string };
    expect(body.model).toBe("gemini-4-hydrogen");
    expect(body.input).toContain("sys");
    expect(body.input).toContain("hello");
    expect(body.input).toMatch(/ONLY a valid JSON object/i);
  });

  it("parses Gemini candidates[0].content.parts[].text responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello from gemini" }] } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      env: baseEnv({ GEMINI_API_KEY: "gemini-test-key" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe("hello from gemini");
  });

  it("parses Gemini output array responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ output: [{ type: "text", text: "array output" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      env: baseEnv({ GEMINI_API_KEY: "gemini-test-key" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe("array output");
  });

  it("maps Gemini 401 to a clear AI_AUTH_ERROR", async () => {
    const fetchMock = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const error = await aiChatText({
      system: "s",
      user: "u",
      env: baseEnv({ GEMINI_API_KEY: "bad-key" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUpstreamError);
    expect((error as AiUpstreamError).code).toBe("AI_AUTH_ERROR");
    expect((error as AiUpstreamError).status).toBe(502);
    expect((error as Error).message).toMatch(/authentication failed/i);
  });

  it("maps Gemini 429 to AI_RATE_LIMITED and 5xx to AI_REQUEST_FAILED", async () => {
    const rateLimited = vi.fn(async () => new Response("slow down", { status: 429 }));
    const rlError = await aiChatText({
      system: "s",
      user: "u",
      env: baseEnv({ GEMINI_API_KEY: "gemini-test-key" }),
      fetchFn: rateLimited as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect((rlError as AiUpstreamError).code).toBe("AI_RATE_LIMITED");

    const serverError = vi.fn(async () => new Response("boom", { status: 500 }));
    const seError = await aiChatText({
      system: "s",
      user: "u",
      env: baseEnv({ GEMINI_API_KEY: "gemini-test-key" }),
      fetchFn: serverError as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect((seError as AiUpstreamError).code).toBe("AI_REQUEST_FAILED");
  });

  it("calls OpenAI chat completions and returns the content", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "{\"ok\":true}" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      jsonMode: true,
      env: baseEnv({ OPENAI_API_KEY: "sk-test" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe("{\"ok\":true}");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).model).toBe("gpt-4o-mini");
  });

  it("calls Anthropic messages and strips JSON fences", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ content: [{ type: "text", text: "```json\n{\"ok\":1}\n```" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      jsonMode: true,
      env: baseEnv({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe("{\"ok\":1}");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("api.anthropic.com");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-test");
  });

  it("maps provider HTTP failures to AiUpstreamError (502)", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 500 }));
    await expect(
      aiChatText({
        system: "s",
        user: "u",
        env: baseEnv({ OPENAI_API_KEY: "sk-test" }),
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(AiUpstreamError);
  });
});

describe("getAiStatus (health)", () => {
  it("reports provider/model without leaking the key", () => {
    const status = getAiStatus(baseEnv({ OPENAI_API_KEY: "sk-super-secret", OPENAI_MODEL: "gpt-4o-mini" }));
    expect(status.configured).toBe(true);
    expect(status.provider).toBe("openai");
    expect(status.model).toBe("gpt-4o-mini");
    expect(JSON.stringify(status)).not.toContain("sk-super-secret");
  });

  it("reports the active Gemini provider and configured state without leaking the key", () => {
    const status = getAiStatus(baseEnv({ GEMINI_API_KEY: "gemini-super-secret" }));
    expect(status.configured).toBe(true);
    expect(status.provider).toBe("gemini");
    expect(status.model).toBe("gemini-4-hydrogen");
    expect(JSON.stringify(status)).not.toContain("gemini-super-secret");
  });
});
