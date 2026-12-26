import { afterEach, describe, expect, it, vi } from "vitest";
import { decomposePrompt, extractJsonValue, extractJsonWithError, repairJson } from "@lib/risk/llm";
import { AiNotConfiguredError, AiUpstreamError } from "@lib/ai/provider";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

const geminiEnv = {
  NODE_ENV: "production",
  AI_PROVIDER: "gemini",
  GEMINI_API_KEY: "gemini-test-key",
};

const componentPayload = {
  components: [
    {
      title: "Payments & Billing Integration",
      domain: "financial",
      affectedLayers: ["backend", "frontend"],
      riskDimensions: {
        dataSensitivity: 70,
        authAuthzImpact: 60,
        financialBillingExposure: 88,
        infraSchemaMutation: 40,
        externalApiBlastRadius: 55,
      },
      description: "Charge customers via Stripe and reconcile invoices.",
      whyRisky: "Moves real money through payment providers.",
      whatCouldGoWrong: "Double charges or incorrect amounts.",
      recommendedAction: "Require human approval and idempotency tests.",
      acceptanceCriteria: ["A charge is created exactly once per idempotency key."],
    },
  ],
};

function geminiFetch(text: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ output_text: text }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("decomposePrompt — finalization contract", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses the deterministic mock only under ALLOW_MOCK_AI=true + NODE_ENV=test", async () => {
    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: { NODE_ENV: "test", ALLOW_MOCK_AI: "true" },
    });
    expect(source).toBe("mock");
    expect(components.length).toBeGreaterThanOrEqual(1);
    for (const component of components) {
      expect(component.description).toBeTruthy();
      expect(component.acceptanceCriteria?.length).toBeGreaterThanOrEqual(1);
      // Deterministic ids from prompt + title.
      expect(component.id).toMatch(/^c-[0-9a-f]{8}$/);
    }
  });

  it("fails loudly (AiNotConfiguredError) in production-mode env without a key — no heuristic fallback", async () => {
    await expect(
      decomposePrompt("Add Stripe payment processing", {
        env: { NODE_ENV: "production", ALLOW_MOCK_AI: "true" },
      }),
    ).rejects.toBeInstanceOf(AiNotConfiguredError);
  });

  it("fails loudly when the mock flags are off even under NODE_ENV=test", async () => {
    await expect(
      decomposePrompt("Add Stripe payment processing", {
        env: { NODE_ENV: "test", ALLOW_MOCK_AI: "false" },
      }),
    ).rejects.toBeInstanceOf(AiNotConfiguredError);
  });

  it("fails loudly with 503 AI_NOT_CONFIGURED when AI_PROVIDER=gemini but GEMINI_API_KEY is missing", async () => {
    const error = await decomposePrompt("Add Stripe payment processing", {
      env: { NODE_ENV: "production", AI_PROVIDER: "gemini", OPENAI_API_KEY: "sk-real" },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiNotConfiguredError);
    expect((error as AiNotConfiguredError).code).toBe("AI_NOT_CONFIGURED");
    expect((error as AiNotConfiguredError).status).toBe(503);
  });

  it("decomposes via Gemini Interactions API: sends x-goog-api-key + { model, input } and parses JSON into tasks", async () => {
    const fetchMock = geminiFetch(JSON.stringify(componentPayload));

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: geminiEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components).toHaveLength(1);
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(components[0].riskDimensions.financialBillingExposure).toBe(88);
    expect(components[0].acceptanceCriteria).toEqual(["A charge is created exactly once per idempotency key."]);
    expect(components[0].id).toMatch(/^c-[0-9a-f]{8}$/);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GEMINI_URL);
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gemini-test-key");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(String(init.body)) as { model: string; input: string };
    expect(body.model).toBe("gemini-4-hydrogen");
    expect(body.input).toContain("Add Stripe payment processing");
  });

  it("recovers JSON wrapped in markdown fences and prose (robust extraction)", async () => {
    const wrapped = `Here is the decomposition:\n\`\`\`json\n${JSON.stringify(componentPayload)}\n\`\`\`\nHope that helps!`;
    const fetchMock = geminiFetch(wrapped);

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: geminiEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries once with a repair instruction when the first response is not valid JSON", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ output_text: "I cannot produce that." }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ output_text: JSON.stringify(componentPayload) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: geminiEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const secondBody = JSON.parse(String(secondInit.body)) as { input: string };
    expect(secondBody.input).toMatch(/not valid JSON/i);
  });

  it("fails clearly with AI_REQUEST_FAILED when both attempts return invalid JSON", async () => {
    const fetchMock = geminiFetch("not json at all");
    const error = await decomposePrompt("Add Stripe payment processing", {
      env: geminiEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUpstreamError);
    expect((error as AiUpstreamError).code).toBe("AI_REQUEST_FAILED");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps a Gemini 401 to a clear AI_AUTH_ERROR", async () => {
    const fetchMock = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const error = await decomposePrompt("Add Stripe payment processing", {
      env: geminiEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiUpstreamError);
    expect((error as AiUpstreamError).code).toBe("AI_AUTH_ERROR");
    expect((error as Error).message).toMatch(/authentication failed/i);
  });

  it("decomposes via Anthropic when AI_PROVIDER=anthropic (mocked fetch)", async () => {
    const payload = {
      components: [
        {
          title: "Auth Sessions",
          domain: "security",
          affectedLayers: ["backend"],
          riskDimensions: {
            dataSensitivity: 10,
            authAuthzImpact: 12,
            financialBillingExposure: 0,
            infraSchemaMutation: 5,
            externalApiBlastRadius: 3,
          },
          description: "Session handling.",
          whyRisky: "Session fixation risk.",
          whatCouldGoWrong: "Hijacked sessions.",
          recommendedAction: "Review under HIGH gate.",
          acceptanceCriteria: ["Sessions expire after inactivity."],
        },
      ],
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(payload) }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { components, source } = await decomposePrompt("Add auth sessions please", {
      env: {
        NODE_ENV: "production",
        AI_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "sk-ant-test",
      },
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(source).toBe("llm");
    expect(components[0].title).toBe("Auth Sessions");
    expect(components[0].acceptanceCriteria).toEqual(["Sessions expire after inactivity."]);
  });
});

describe("decomposePrompt — Kaya/DeepSeek JSON robustness (mocked fetch)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const kayaEnv: Record<string, string | undefined> = {
    NODE_ENV: "production",
    AI_PROVIDER: "kaya",
    OPENAI_API_KEY: "sk-llm-test-key",
  };
  const KAYA_URL = "https://kayaai.ir/api/chat/completions";

  function kayaFetch(text: string) {
    return vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
  }

  it("parses a normal JSON response and requests json_object + max_tokens >= 4096", async () => {
    const fetchMock = kayaFetch(JSON.stringify(componentPayload));

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: kayaEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(KAYA_URL);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it("parses JSON wrapped in markdown fences", async () => {
    const fenced = `\`\`\`json\n${JSON.stringify(componentPayload)}\n\`\`\``;
    const fetchMock = kayaFetch(fenced);

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: kayaEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("repairs a truncated JSON response (unclosed braces) instead of failing", async () => {
    // DeepSeek truncated the response right before the trailing "]}".
    const full = JSON.stringify(componentPayload);
    const truncated = full.slice(0, -2);
    const fetchMock = kayaFetch(truncated);

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: kayaEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(components[0].acceptanceCriteria).toEqual([
      "A charge is created exactly once per idempotency key.",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("includes the exact parse error in the repair retry", async () => {
    let expectedError = "";
    try {
      JSON.parse("definitely not json");
    } catch (e) {
      expectedError = (e as Error).message;
    }

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: "definitely not json" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(componentPayload) } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const { components, source } = await decomposePrompt("Add Stripe payment processing", {
      env: kayaEnv,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(source).toBe("llm");
    expect(components[0].title).toBe("Payments & Billing Integration");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const secondBody = JSON.parse(String(secondInit.body)) as { messages: Array<{ content: string }> };
    const retryMessage = secondBody.messages.find((m) => m.content.includes("not valid JSON"))?.content ?? "";
    expect(retryMessage).toMatch(/not valid JSON/i);
    expect(retryMessage).toContain(expectedError);
  });
});

describe("extractJsonValue / repairJson", () => {
  it("parses plain JSON objects and arrays", () => {
    expect(extractJsonValue('{"a":1}')).toEqual({ a: 1 });
    expect(extractJsonValue('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it("strips markdown fences and surrounding prose", () => {
    expect(extractJsonValue('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonValue('Sure! Here you go: {"a":1} — done.')).toEqual({ a: 1 });
  });

  it("handles braces inside strings", () => {
    expect(extractJsonValue('{"a":"} not a close"}')).toEqual({ a: "} not a close" });
  });

  it("repairs truncated payloads (unclosed string, braces, brackets, trailing comma)", () => {
    expect(extractJsonValue('{"a":1')).toEqual({ a: 1 });
    expect(extractJsonValue('{"a":"x')).toEqual({ a: "x" });
    expect(extractJsonValue('{"components":[{"title":"x"')).toEqual({
      components: [{ title: "x" }],
    });
    expect(extractJsonValue('{"a":1,')).toEqual({ a: 1 });
    expect(extractJsonValue('[1,2,3')).toEqual([1, 2, 3]);
  });

  it("returns null when no JSON or no repairable JSON is present", () => {
    expect(extractJsonValue("no json here")).toBeNull();
    expect(extractJsonValue('{"a":')).toBeNull();
    expect(repairJson("no json here")).toBeNull();
    expect(repairJson('{"a":')).toBeNull();
  });

  it("reports the exact parse error via extractJsonWithError", () => {
    const { value, error } = extractJsonWithError("definitely not json");
    expect(value).toBeNull();
    expect(error).toMatch(/Unexpected token/i);
  });
});
