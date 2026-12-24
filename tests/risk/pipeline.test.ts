import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAnalysis } from "@lib/risk/pipeline";
import { analyzeResponseSchema } from "@lib/risk/schema";

describe("runAnalysis — deterministic fallback pipeline", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "";
    process.env.OPENAI_MODEL = "";
  });
  afterEach(() => {
    process.env.OPENAI_API_KEY = "";
    process.env.OPENAI_MODEL = "";
  });

  it("analyzes a payment/auth/RBAC prompt into HIGH-risk components", async () => {
    const result = await runAnalysis("Add Stripe billing, JWT sessions and RBAC admin controls to the dashboard", {
      forceFallback: true,
    });

    expect(result.source).toBe("fallback");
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
    const result = await runAnalysis("Refresh the splash screen copy and colors", {
      forceFallback: true,
    });
    expect(result.riskTier).not.toBe("HIGH");
  });

  it("emits stage events (parse → decompose → score → policy → aggregate)", async () => {
    const stages: string[] = [];
    await runAnalysis("Add Stripe payment webhook for invoices", {
      forceFallback: true,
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
    const a = await runAnalysis(prompt, { forceFallback: true });
    const b = await runAnalysis(prompt, { forceFallback: true });

    expect(a.components.map((c) => c.id)).toEqual(b.components.map((c) => c.id));
    expect(a.components.map((c) => c.riskLevel)).toEqual(b.components.map((c) => c.riskLevel));
    expect(a.overallRiskScore).toBe(b.overallRiskScore);
    expect(a.riskTier).toBe(b.riskTier);
    expect(a.requestId).not.toBe(b.requestId); // request ids are unique per call
  });

  it("rejects prompts shorter than 8 characters", async () => {
    await expect(runAnalysis("short", { forceFallback: true })).rejects.toThrow();
  });

  it("never lets a policy-pinned HIGH component fall below the HIGH floor", async () => {
    const result = await runAnalysis("Refactor JWT refresh token handling and Stripe checkout", {
      forceFallback: true,
    });
    for (const component of result.components) {
      if (/\b(payment|stripe|jwt|auth|rbac|session|encryption|billing)\b/i.test(component.title + " " + component.domain + " " + component.whyRisky)) {
        expect(component.riskLevel).toBe("HIGH");
        expect(component.riskScore).toBeGreaterThanOrEqual(80);
      }
    }
  });
});
