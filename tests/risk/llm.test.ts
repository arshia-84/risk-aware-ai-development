import { afterEach, describe, expect, it, vi } from "vitest";
import { decomposePrompt } from "@lib/risk/llm";
import { AiNotConfiguredError } from "@lib/ai/provider";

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
