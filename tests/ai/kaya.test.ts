import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AiNotConfiguredError,
  AiUpstreamError,
  DEFAULT_TIMEOUT_MS,
  KAYA_TIMEOUT_MS,
  aiChatText,
  getAiConfig,
  getAiStatus,
  resolveAiProvider,
} from "@lib/ai/provider";
import { runAnalysis } from "@lib/risk/pipeline";

// Kaya AI test environment. Kaya is the default OpenAI-compatible provider
// (https://kayaai.ir/api). It is selected by AI_PROVIDER=kaya and shares the
// OpenAI transport: OPENAI_API_KEY (Bearer), OPENAI_BASE_URL, OPENAI_MODEL.
const baseEnv = (overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
  NODE_ENV: "production",
  ...overrides,
});

const KAYA_URL = "https://kayaai.ir/api/chat/completions";

function kayaEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return baseEnv({
    AI_PROVIDER: "kaya",
    OPENAI_API_KEY: "sk-llm-test-key",
    ...overrides,
  });
}

describe("resolveAiProvider / getAiConfig — kaya as default OpenAI-compatible provider", () => {
  it("selects kaya via explicit AI_PROVIDER=kaya and requires OPENAI_API_KEY", () => {
    expect(resolveAiProvider(kayaEnv())).toBe("kaya");
    const config = getAiConfig(kayaEnv());
    expect(config.provider).toBe("kaya");
    expect(config.apiKey).toBe("sk-llm-test-key");
    expect(config.configured).toBe(true);
    // Default model + base URL for kaya.
    expect(config.model).toBe("deepseek/deepseek-v4-flash");
    expect(config.baseUrl).toBe("https://kayaai.ir/api");
  });

  it("allows OPENAI_MODEL override for kaya and falls back to deepseek default when missing", () => {
    expect(getAiConfig(kayaEnv({ OPENAI_MODEL: "deepseek/deepseek-v4-flash" })).model).toBe(
      "deepseek/deepseek-v4-flash",
    );
    expect(getAiConfig(kayaEnv({ OPENAI_MODEL: "custom/model" })).model).toBe("custom/model");
    expect(getAiConfig(kayaEnv()).model).toBe("deepseek/deepseek-v4-flash");
  });

  it("honours an OPENAI_BASE_URL override without double slashes or /v1 injection", () => {
    expect(getAiConfig(kayaEnv({ OPENAI_BASE_URL: "https://gateway.example.com/kaya/" })).baseUrl).toBe(
      "https://gateway.example.com/kaya/",
    );
  });

  it("auto-detects the openai/kaya path (OPENAI_API_KEY set) before gemini", () => {
    expect(resolveAiProvider(baseEnv({ OPENAI_API_KEY: "sk-x", GEMINI_API_KEY: "g" }))).toBe("openai");
  });
});

describe("aiChatText — kaya transport (mocked fetch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("posts to https://kayaai.ir/api/chat/completions with Bearer auth, model and messages", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "hello",
      jsonMode: true,
      env: kayaEnv(),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe('{"ok":true}');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    // Exactly https://kayaai.ir/api/chat/completions — no double slashes, no /v1.
    expect(url).toBe(KAYA_URL);

    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-llm-test-key");
    expect(headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(String(init.body)) as {
      model: string;
      response_format?: { type: string };
      max_tokens?: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe("deepseek/deepseek-v4-flash");
    // JSON mode asks Kaya/DeepSeek for a bare JSON object with ample token budget.
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBeGreaterThanOrEqual(4096);
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.messages.some((m) => m.role === "user" && m.content === "hello")).toBe(true);
    expect(body.messages.some((m) => m.role === "system" && m.content === "sys")).toBe(true);
  });

  it("floors max_tokens at 4096 for json-mode calls even when a lower value is requested", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    await aiChatText({
      system: "sys",
      user: "hello",
      jsonMode: true,
      maxTokens: 512,
      env: kayaEnv(),
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { max_tokens: number; response_format: { type: string } };
    expect(body.max_tokens).toBe(4096);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("strips a DeepSeek-style markdown-fenced JSON response (defensive extraction)", async () => {
    const fenced = "```json\n{\"components\":[{\"title\":\"x\"}]}\n```";
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: fenced } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const text = await aiChatText({
      system: "sys",
      user: "u",
      jsonMode: true,
      env: kayaEnv(),
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(text).toBe('{"components":[{"title":"x"}]}');
  });

  it("maps kaya 401 to AI_AUTH_ERROR, 429 to AI_RATE_LIMITED, 5xx to AI_REQUEST_FAILED", async () => {
    const authErr = await aiChatText({
      system: "s",
      user: "u",
      env: kayaEnv(),
      fetchFn: (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(authErr).toBeInstanceOf(AiUpstreamError);
    expect((authErr as AiUpstreamError).code).toBe("AI_AUTH_ERROR");

    const rateErr = await aiChatText({
      system: "s",
      user: "u",
      env: kayaEnv(),
      fetchFn: (async () => new Response("slow", { status: 429 })) as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect((rateErr as AiUpstreamError).code).toBe("AI_RATE_LIMITED");

    const serverErr = await aiChatText({
      system: "s",
      user: "u",
      env: kayaEnv(),
      fetchFn: (async () => new Response("boom", { status: 503 })) as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect((serverErr as AiUpstreamError).code).toBe("AI_REQUEST_FAILED");
  });

  it("uses a 90000ms AbortSignal.timeout for Kaya when no timeoutMs is given", async () => {
    expect(KAYA_TIMEOUT_MS).toBe(90_000);
    expect(DEFAULT_TIMEOUT_MS).toBe(90_000);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      await expect(
        aiChatText({
          system: "s",
          user: "u",
          env: kayaEnv(),
          fetchFn: fetchMock as unknown as typeof fetch,
        }),
      ).resolves.toBe("ok");
      expect(timeoutSpy).toHaveBeenCalledWith(90_000);
      expect(timeoutSpy).toHaveBeenCalledWith(KAYA_TIMEOUT_MS);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("maps an aborted/timeout request to AI_TIMEOUT", async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("The operation was aborted")));
      });
    });
    const error = await aiChatText({
      system: "s",
      user: "u",
      timeoutMs: 10,
      env: kayaEnv(),
      fetchFn: fetchMock as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUpstreamError);
    expect((error as AiUpstreamError).code).toBe("AI_TIMEOUT");
    expect((error as AiUpstreamError).status).toBe(502);
    expect((error as Error).message).toMatch(/Kaya AI request timed out after 10ms \(AI_TIMEOUT\)/i);
  });

  it("maps a DOMException AbortError from fetch to a clear AI_TIMEOUT error (90s default)", async () => {
    const fetchMock = vi.fn(async () => {
      throw new DOMException("The operation was aborted", "AbortError");
    });
    const error = await aiChatText({
      system: "s",
      user: "u",
      env: kayaEnv(),
      fetchFn: fetchMock as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUpstreamError);
    expect((error as AiUpstreamError).code).toBe("AI_TIMEOUT");
    expect((error as AiUpstreamError).status).toBe(502);
    expect((error as Error).message).toMatch(/Kaya AI request timed out after 90000ms \(AI_TIMEOUT\)/i);
  });

  it("fails with 503 AI_NOT_CONFIGURED when AI_PROVIDER=kaya but OPENAI_API_KEY is missing (no silent fallback)", async () => {
    const error = await aiChatText({
      system: "s",
      user: "u",
      env: baseEnv({ AI_PROVIDER: "kaya" }),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiNotConfiguredError);
    expect((error as AiNotConfiguredError).code).toBe("AI_NOT_CONFIGURED");
    expect((error as AiNotConfiguredError).status).toBe(503);
  });
});

describe("runAnalysis — kaya + DeepSeek-style response with HIGH policy override", () => {
  beforeEach(() => {
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AI_PROVIDER", "kaya");
    vi.stubEnv("OPENAI_API_KEY", "sk-llm-test-key");
    delete process.env.GEMINI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("extracts a DeepSeek-wrapped JSON decomposition and pins payments/auth/RBAC HIGH", async () => {
    const llmPayload = {
      components: [
        {
          title: "Payments & Billing Integration",
          domain: "financial",
          affectedLayers: ["backend", "frontend"],
          riskDimensions: {
            dataSensitivity: 4,
            authAuthzImpact: 3,
            financialBillingExposure: 5,
            infraSchemaMutation: 2,
            externalApiBlastRadius: 4,
          },
          description: "Charge customers via Stripe and reconcile invoices.",
          whyRisky: "Moves real money through payment providers.",
          whatCouldGoWrong: "Double charges or incorrect amounts.",
          recommendedAction: "Require human approval and idempotency tests.",
          acceptanceCriteria: ["A charge is created exactly once per idempotency key."],
        },
        {
          title: "JWT Session & RBAC Controls",
          domain: "security",
          affectedLayers: ["backend", "database"],
          riskDimensions: {
            dataSensitivity: 6,
            authAuthzImpact: 4,
            financialBillingExposure: 0,
            infraSchemaMutation: 3,
            externalApiBlastRadius: 2,
          },
          description: "Issue JWTs and enforce RBAC on protected routes.",
          whyRisky: "Auth mistakes cascade across the product.",
          whatCouldGoWrong: "Privilege escalation or token leakage.",
          recommendedAction: "Add auth integration tests and require review.",
          acceptanceCriteria: ["Every role x action pairing is tested."],
        },
        {
          title: "Cosmetic Button Restyle",
          domain: "frontend",
          affectedLayers: ["frontend"],
          riskDimensions: {
            dataSensitivity: 0,
            authAuthzImpact: 0,
            financialBillingExposure: 0,
            infraSchemaMutation: 0,
            externalApiBlastRadius: 0,
          },
          description: "Restyle a button.",
          whyRisky: "Layout-only change.",
          whatCouldGoWrong: "Visual regression.",
          recommendedAction: "Ship behind existing tests.",
          acceptanceCriteria: ["Screenshot review passes."],
        },
      ],
    };

    // DeepSeek via Kaya may wrap the JSON in prose and a markdown fence.
    const wrapped = `Sure! Here is the decomposition you requested:\n\n\`\`\`json\n${JSON.stringify(
      llmPayload,
    )}\n\`\`\`\n\nLet me know if you need any adjustments.`;

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: wrapped } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAnalysis("Add payments, JWT/RBAC auth, and restyle the checkout button");

    // Request reached the Kaya endpoint with Bearer auth.
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(KAYA_URL);
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer sk-llm-test-key");
    expect(JSON.parse(String(init.body)).model).toBe("deepseek/deepseek-v4-flash");

    expect(result.source).toBe("llm");
    expect(result.riskTier).toBe("HIGH");

    const payments = result.components.find((c) => c.title.includes("Payments"));
    expect(payments).toBeTruthy();
    // Policy overrides run AFTER decomposition: pinned HIGH regardless of low scores.
    expect(payments!.riskLevel).toBe("HIGH");
    expect(payments!.riskScore).toBeGreaterThanOrEqual(80);
    expect(payments!.policyOverride).toMatch(/Policy override/);
    // LLM-authored fields survive the pipeline.
    expect(payments!.description).toMatch(/Stripe/);

    const rbac = result.components.find((c) => c.title.includes("RBAC"));
    expect(rbac!.riskLevel).toBe("HIGH");
    expect(rbac!.riskScore).toBeGreaterThanOrEqual(80);

    const cosmetic = result.components.find((c) => c.title.includes("Cosmetic"));
    expect(cosmetic!.riskLevel).toBe("LOW");
  });
});

describe("getAiStatus (health) — kaya reports provider and base URL presence", () => {
  it("reports kaya provider, deepseek model and baseUrl present without leaking the key", () => {
    const status = getAiStatus(kayaEnv({ OPENAI_MODEL: "deepseek/deepseek-v4-flash" }));
    expect(status.configured).toBe(true);
    expect(status.provider).toBe("kaya");
    expect(status.model).toBe("deepseek/deepseek-v4-flash");
    expect(status.baseUrlPresent).toBe(true);
    expect(JSON.stringify(status)).not.toContain("sk-llm-test-key");
  });

  it("reports baseUrlPresent=false for anthropic and an unconfigured kaya as degraded", () => {
    const anthropic = getAiStatus(baseEnv({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant" }));
    expect(anthropic.baseUrlPresent).toBe(false);

    const noKey = getAiStatus(baseEnv({ AI_PROVIDER: "kaya" }));
    expect(noKey.configured).toBe(false);
    expect(noKey.provider).toBe("kaya");
    expect(noKey.baseUrlPresent).toBe(true); // default base URL exists even without a key
  });
});
