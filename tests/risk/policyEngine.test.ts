import { describe, expect, it } from "vitest";
import { applyPolicyOverrides, policyText, HIGH_PIN_MIN_SCORE } from "@lib/risk/policyEngine";
import { computeComponentScore } from "@lib/risk/scoring";
import type { RiskDimensions } from "@lib/risk/types";

const LOW_COMPONENT: RiskDimensions = {
  dataSensitivity: 20,
  authAuthzImpact: 10,
  financialBillingExposure: 10,
  infraSchemaMutation: 10,
  externalApiBlastRadius: 10,
};

describe("policy engine — payments, auth, RBAC pinned HIGH", () => {
  it.each([
    ["payment", "Add payment processing to checkout"],
    ["payments", "Process payments for the course catalog"],
    ["stripe", "Integrate Stripe billing for subscriptions"],
    ["billing", "Add invoice billing with tax handling"],
    ["auth", "Rework authentication middleware"],
    ["authorization", "Fix authorization on private workspace routes"],
    ["jwt", "Rotate JWT signing keys"],
    ["session", "Refactor session handling and expiry"],
    ["token", "Rotate authentication token signing keys"],
    ["rbac", "Add RBAC team-scoping rules"],
    ["role-based access control", "Implement role-based access control for workspace routes"],
    ["encryption", "Encrypt stored credentials at rest"],
    ["oauth", "Add Google OAuth login"],
  ])("pins a task mentioning %s to HIGH even with a low computed score", (_keyword, title) => {
    const dimensions = { ...LOW_COMPONENT };
    const computed = computeComponentScore(dimensions);
    const result = applyPolicyOverrides({ title }, computed);

    expect(result.pinnedHigh).toBe(true);
    expect(result.riskLevel).toBe("HIGH");
    expect(result.riskScore).toBeGreaterThanOrEqual(HIGH_PIN_MIN_SCORE);
    expect(result.riskScore).toBeLessThanOrEqual(100);
  });

  it("never downgrades a HIGH-risk task, even when the LLM score is extreme (95)", () => {
    const result = applyPolicyOverrides({ title: "Refactor payment reconciliation" }, 95);
    expect(result.riskLevel).toBe("HIGH");
    expect(result.riskScore).toBeGreaterThanOrEqual(HIGH_PIN_MIN_SCORE);
  });

  it("never downgrades a HIGH-risk task, even when the LLM score is extremely low (5)", () => {
    const result = applyPolicyOverrides({ title: "Fix RBAC admin checks" }, 5);
    expect(result.riskLevel).toBe("HIGH");
    expect(result.riskScore).toBe(HIGH_PIN_MIN_SCORE);
  });

  it("pins HIGH-risk tasks even when matched only inside free text (whyRisky)", () => {
    const result = applyPolicyOverrides(
      { title: "Reports page", whyRisky: "This requires JWT validation end-to-end" },
      20,
    );
    expect(result.riskLevel).toBe("HIGH");
    expect(result.pinnedHigh).toBe(true);
  });
});

describe("policy engine — MEDIUM floor for data/permissions/etc.", () => {
  it.each(["sql", "migration", "permissions", "rate-limit", "validation", "webhook"])(
    "forces at least MEDIUM for a task mentioning %s",
    (keyword) => {
      const title = `Support ${keyword} schema changes`;
      const result = applyPolicyOverrides({ title }, 10);
      expect(result.riskLevel).not.toBe("LOW");
      expect(result.riskLevel === "HIGH" || result.riskLevel === "MEDIUM").toBe(true);
      expect(result.riskScore).toBeGreaterThanOrEqual(40);
    },
  );

  it("does not fire for tasks with no risk keyword", () => {
    const result = applyPolicyOverrides({ title: "Add a friendly empty-state message" }, 10);
    expect(result.pinnedHigh).toBe(false);
    expect(result.riskLevel).toBe("LOW");
    expect(result.matchedHigh).toHaveLength(0);
    expect(result.matchedMedium).toHaveLength(0);
  });
});

describe("policyText", () => {
  it("concatenates every free-text source", () => {
    const text = policyText({
      title: "T",
      domain: "D",
      whyRisky: "W",
      whatCouldGoWrong: "X",
      recommendedAction: "A",
      affectedLayers: ["backend", "database"],
    });
    expect(text).toContain("T");
    expect(text).toContain("D");
    expect(text).toContain("W");
    expect(text).toContain("X");
    expect(text).toContain("A");
    expect(text).toContain("backend");
    expect(text).toContain("database");
  });
});
