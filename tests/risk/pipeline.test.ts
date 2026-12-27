import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAnalysis } from "@lib/risk/pipeline";
import { analyzeResponseSchema } from "@lib/risk/schema";

// The deterministic mock decomposition is enabled by the test setup
// (ALLOW_MOCK_AI=true + NODE_ENV=test). The LLM-path test below disables the
// mock and stubs global fetch instead.

describe("runAnalysis — deterministic mock pipeline (tests only)", () => {
  it("analyzes a payment/auth/RBAC prompt into HIGH-risk components", async () => {
    const result = await runAnalysis("Add Stripe billing, JWT sessions and RBAC admin controls to the dashboard");

    expect(result.source).toBe("mock");
    expect(result.components.length).toBeGreaterThanOrEqual(1);
    expect(result.components.length).toBeLessThanOrEqual(12);
    // Project must never come back LOW when payment/auth/RBAC are involved.
    expect(result.riskTier).toBe("HIGH");
    expect(result.highRiskCount).toBeGreaterThanOrEqual(1);
    expect(result.overallRiskScore).toBeGreaterThanOrEqual(75);

    // Validate against the API contract.
    const parsed = analyzeResponseSchema.safeParse(result);
    expect(parsed.success).toBe(true);
  });

  it("returns a LOW overall tier for a purely cosmetic prompt", async () => {
    const result = await runAnalysis("Refresh the splash screen copy and colors");
    expect(result.riskTier).not.toBe("HIGH");
  });

  it("emits stage events (parse → decompose → score → policy → aggregate)", async () => {
    const stages: string[] = [];
    await runAnalysis("Add Stripe payment webhook for invoices", {
      onStage: (s) => stages.push(`${s.name}:${s.status}`),
    });
    expect(stages).toContain("parse:completed");
    expect(stages).toContain("decompose:completed");
    expect(stages).toContain("score:completed");
    expect(stages).toContain("policy:completed");
    expect(stages).toContain("aggregate:completed");
  });

  it("is deterministic for the same prompt (stable ids and tiers)", async () => {
    const prompt = "Add Stripe payment processing";
    const a = await runAnalysis(prompt);
    const b = await runAnalysis(prompt);

    expect(a.components.map((c) => c.id)).toEqual(b.components.map((c) => c.id));
    expect(a.components.map((c) => c.riskLevel)).toEqual(b.components.map((c) => c.riskLevel));
    expect(a.overallRiskScore).toBe(b.overallRiskScore);
    expect(a.riskTier).toBe(b.riskTier);
    expect(a.requestId).not.toBe(b.requestId); // request ids are unique per call
  });

  it("rejects prompts shorter than 8 characters", async () => {
    await expect(runAnalysis("short")).rejects.toThrow();
  });

  it("never lets a policy-pinned HIGH component fall below the HIGH floor", async () => {
    const result = await runAnalysis("Refactor JWT refresh token handling and Stripe checkout");
    for (const component of result.components) {
      if (/\b(payment|stripe|jwt|auth|rbac|session|encryption|billing)\b/i.test(component.title + " " + component.domain + " " + component.whyRisky)) {
        expect(component.riskLevel).toBe("HIGH");
        expect(component.riskScore).toBeGreaterThanOrEqual(80);
      }
    }
  });
});

describe("runAnalysis — LLM path with mocked provider fetch (Gemini)", () => {
  beforeEach(() => {
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AI_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("pins payments HIGH deterministically even when the LLM scores every dimension near zero", async () => {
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
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ output_text: JSON.stringify(llmPayload) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAnalysis("Add payments and restyle the checkout button");

    expect(result.source).toBe("llm");
    const payments = result.components.find((c) => c.title.includes("Payments"));
    expect(payments).toBeTruthy();
    // Policy overrides run AFTER the LLM: pinned HIGH regardless of low scores.
    expect(payments!.riskLevel).toBe("HIGH");
    expect(payments!.riskScore).toBeGreaterThanOrEqual(80);
    expect(payments!.policyOverride).toMatch(/Policy override/);
    // LLM-authored fields survive the pipeline.
    expect(payments!.description).toMatch(/Stripe/);
    expect(payments!.acceptanceCriteria).toEqual(["A charge is created exactly once per idempotency key."]);
    // Deterministic ids from prompt + title.
    expect(payments!.id).toMatch(/^c-[0-9a-f]{8}$/);

    const cosmetic = result.components.find((c) => c.title.includes("Cosmetic"));
    expect(cosmetic!.riskLevel).toBe("LOW");
  });

  it("back-fills all-zero dimensions so the risk-breakdown bars are never empty", async () => {
    // The LLM copies the schema example's `0` placeholders for an auth
    // component. The policy engine pins it HIGH (80), and the pipeline must
    // derive non-zero dimensions from that score so the bars render filled.
    const llmPayload = {
      components: [
        {
          title: "Authentication & Session Handling",
          domain: "security",
          affectedLayers: ["backend", "frontend"],
          riskDimensions: {
            dataSensitivity: 0,
            authAuthzImpact: 0,
            financialBillingExposure: 0,
            infraSchemaMutation: 0,
            externalApiBlastRadius: 0,
          },
          description: "JWT login and session refresh.",
          whyRisky: "Auth touches every account.",
          whatCouldGoWrong: "Token leakage or session hijacking.",
          recommendedAction: "Review the full auth flow under a HIGH gate.",
          acceptanceCriteria: ["Tokens expire and refresh correctly."],
        },
      ],
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ output_text: JSON.stringify(llmPayload) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAnalysis("Add JWT authentication and session management");
    const auth = result.components[0];
    expect(auth.riskLevel).toBe("HIGH");
    expect(auth.riskScore).toBeGreaterThanOrEqual(80);
    // Every dimension is now non-zero → the "Risk breakdown" bars are filled.
    expect(auth.riskDimensions.authAuthzImpact).toBeGreaterThanOrEqual(80);
    for (const value of Object.values(auth.riskDimensions)) {
      expect(value).toBeGreaterThan(0);
    }
  });
});
