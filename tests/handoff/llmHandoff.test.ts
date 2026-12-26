import { afterEach, describe, expect, it, vi } from "vitest";
import { generateHandoffPrompt } from "@lib/ai/llmHandoff";
import { HANDOFF_FOOTER, HandoffLockedError, type HandoffTask } from "@lib/ai/handoffPrompt";
import { AiNotConfiguredError } from "@lib/ai/provider";

const lowTask: HandoffTask = {
  id: "task-low-1",
  title: "Health Endpoint",
  prompt: "Add a public /health endpoint.",
  riskLevel: "LOW",
  riskScore: 12,
  recommendedMitigations: ["Input validation & boundary enforcement"],
  whyRisky: "Read-only probe.",
  whatCouldGoWrong: "False-negative readiness.",
  blastRadius: "Load balancer only.",
  potentialConsequences: ["Premature traffic routing"],
  description: "Liveness probe.",
  acceptanceCriteria: ["GET /health returns 200 while the process is up."],
  riskDimensions: {
    dataSensitivity: 5,
    authAuthzImpact: 5,
    financialBillingExposure: 0,
    infraSchemaMutation: 5,
    externalApiBlastRadius: 5,
  },
};

const highTask: HandoffTask = {
  ...lowTask,
  id: "task-high-1",
  title: "Payments Integration",
  riskLevel: "HIGH",
  riskScore: 91,
};

const approval = {
  decision: "APPROVED" as const,
  auditId: "audit-entry-123",
  entryHash: "a".repeat(64),
  reviewerEmail: "reviewer@example.com",
  reviewerRole: "security_reviewer",
  approvedAt: "2026-12-24T12:00:00.000Z",
  rationale: "Threat model reviewed with payments team.",
  selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
};

const prodEnv: NodeJS.ProcessEnv = { NODE_ENV: "production" };

function llmFetch(markdown: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: markdown } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

function geminiFetch(markdown: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ output_text: markdown }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("generateHandoffPrompt", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the deterministic template only under the test mock gate", async () => {
    const prompt = await generateHandoffPrompt(lowTask, { generatedAt: "2026-12-24T12:00:00.000Z" }, {
      env: { NODE_ENV: "test", ALLOW_MOCK_AI: "true" },
    });
    expect(prompt).toContain("# Handoff prompt: Health Endpoint");
    expect(prompt).toContain("GET /health returns 200");
    expect(prompt).toContain(HANDOFF_FOOTER);
  });

  it("fails loudly (AiNotConfiguredError, 503) without a key outside tests", async () => {
    await expect(generateHandoffPrompt(lowTask, {}, { env: prodEnv })).rejects.toBeInstanceOf(
      AiNotConfiguredError,
    );
  });

  it("keeps HIGH locked before any provider call when unapproved", async () => {
    const fetchMock = llmFetch("# should not be called");
    await expect(
      generateHandoffPrompt(highTask, {}, {
        env: { NODE_ENV: "production", OPENAI_API_KEY: "sk-test" },
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(HandoffLockedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns LLM Markdown and guarantees the coding-agent footer", async () => {
    const markdown = "# Handoff prompt: Health Endpoint\n\n## Goal\n\n> Add a public /health endpoint.\n";
    const prompt = await generateHandoffPrompt(lowTask, {}, {
      env: { NODE_ENV: "production", OPENAI_API_KEY: "sk-test" },
      fetchFn: llmFetch(markdown) as unknown as typeof fetch,
    });
    expect(prompt).toContain("## Goal");
    expect(prompt).toContain(HANDOFF_FOOTER);
  });

  it("appends verified governance facts when the model drops the audit id (HIGH)", async () => {
    const markdown = "# Handoff prompt: Payments Integration\n\n## Goal\n\n> Add payments.\n\n" + HANDOFF_FOOTER;
    const prompt = await generateHandoffPrompt(
      highTask,
      { approval },
      {
        env: { NODE_ENV: "production", OPENAI_API_KEY: "sk-test" },
        fetchFn: llmFetch(markdown) as unknown as typeof fetch,
      },
    );
    expect(prompt).toContain("## Governance (verified facts)");
    expect(prompt).toContain("audit-entry-123");
    expect(prompt).toContain("a".repeat(64));
    expect(prompt).toContain("Threat model reviewed with payments team.");
  });

  it("passes the verified facts (tier, dimensions, controls, criteria) to the model", async () => {
    const fetchMock = llmFetch("# Handoff prompt: Health Endpoint\n\n" + HANDOFF_FOOTER);
    await generateHandoffPrompt(lowTask, { generatedAt: "2026-12-24T12:00:00.000Z" }, {
      env: { NODE_ENV: "production", OPENAI_API_KEY: "sk-test" },
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
    const userPrompt = body.messages[1].content;
    expect(userPrompt).toContain("Risk tier: LOW");
    expect(userPrompt).toContain("Data sensitivity: 5/100");
    expect(userPrompt).toContain("Input validation & boundary enforcement");
    expect(userPrompt).toContain("GET /health returns 200");
    expect(userPrompt).toContain("Premature traffic routing");
  });
});
