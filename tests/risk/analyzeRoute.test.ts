import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/projects/analyze/route";
import { analyzeResponseSchema } from "@lib/risk/schema";

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/projects/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/projects/analyze", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 200 with a validated response for a valid prompt", async () => {
    const res = await POST(makeRequest({ prompt: "Add Stripe payment processing with RBAC admin controls" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    const parsed = analyzeResponseSchema.safeParse(json);
    expect(parsed.success).toBe(true);
    expect(json.riskTier).toBe("HIGH");
    expect(json.highRiskCount).toBeGreaterThanOrEqual(1);
    // Test setup enables the deterministic mock; a real deployment returns "llm".
    expect(json.source).toBe("mock");
  });

  it("fails loudly with 503 AI_NOT_CONFIGURED when kaya has no key and the test mock is off", async () => {
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    // A different provider's key must not silently configure Kaya.
    vi.stubEnv("GEMINI_API_KEY", "gemini-must-not-be-used");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_PROVIDER", "kaya");

    const res = await POST(makeRequest({ prompt: "Add Stripe payment processing with RBAC admin controls" }));
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe("AI_NOT_CONFIGURED");
    expect(json.error).toMatch(/not configured/i);
  });

  it("returns 400 for a prompt that is too short", async () => {
    const res = await POST(makeRequest({ prompt: "tiny" }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBeDefined();
    expect(json.issues).toBeDefined();
  });

  it("returns 400 for invalid JSON", async () => {
    const res = await POST(makeRequest("{not-json"));
    expect(res.status).toBe(400);
  });

  it("returns 400 for a missing prompt", async () => {
    const res = await POST(makeRequest({ projectId: "p1" }));
    expect(res.status).toBe(400);
  });
});
