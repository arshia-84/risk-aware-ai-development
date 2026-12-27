// GET /api/tasks/[id]/handoff: LOW/MEDIUM immediate, HIGH locked until approved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as handoffRoute } from "@/app/api/tasks/[id]/handoff/route";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { HANDOFF_FOOTER } from "@lib/ai/handoffPrompt";
import { InMemoryAuditLedgerStore } from "@lib/audit/store";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { type GovernanceTask, type GovernanceTaskRepository } from "@lib/governance/tasks";
import { createTestRuntime, FixtureTaskRepository, getRequest, jsonRequest, stubSideEffects, taskParams } from "../governance/helpers";
import { sessionHeaders, signedOut } from "../auth/testSession";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

let runtime: GovernanceRuntime;

beforeEach(() => {
  signedOut();
  runtime = createTestRuntime();
  setGovernanceRuntime(runtime);
});

afterEach(async () => {
  await resetGovernanceRuntime();
});

/** Repository with one task per tier, for LOW and MEDIUM coverage (the catalog is all HIGH). */
function tierRepository(): GovernanceTaskRepository {
  const base = new FixtureTaskRepository();
  const tasks: Record<string, GovernanceTask> = {
    "docs-page": {
      id: "docs-page",
      projectId: "demo-project",
      title: "Docs page",
      prompt: "Add a static documentation page for the health endpoint.",
      riskLevel: "LOW",
      riskScore: 18,
      recommendedMitigations: ["Input validation & boundary enforcement"],
      source: "local-registry",
    },
    "profile-crud": {
      id: "profile-crud",
      projectId: "demo-project",
      title: "Profile CRUD",
      prompt: "Implement profile create, read, update, and delete pages.",
      riskLevel: "MEDIUM",
      riskScore: 57,
      recommendedMitigations: ["Rate limiting", "Input validation & boundary enforcement"],
      source: "local-registry",
    },
  };
  return {
    kind: "local-registry",
    async findTask(taskId: string) {
      return tasks[taskId] ?? (await base.findTask(taskId));
    },
    resolveActor: (actor) => base.resolveActor(actor),
    // Read-only test double: status writes are reported as unsupported (false).
    setTaskStatus: async () => false,
  };
}

function handoffRequest(id: string, headers: Record<string, string> = sessionHeaders("developer")) {
  return getRequest(`http://localhost/api/tasks/${id}/handoff`, headers);
}

describe("GET /api/tasks/[id]/handoff", () => {
  it("returns 401 without a session", async () => {
    const response = await handoffRoute(handoffRequest("docs-page", sessionHeaders(null)), taskParams("docs-page"));
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
  });

  it("returns 404 for an unknown task", async () => {
    const response = await handoffRoute(handoffRequest("no-such-task"), taskParams("no-such-task"));
    expect(response.status).toBe(404);
  });

  it("LOW: 200 immediately, no audit metadata required", async () => {
    setGovernanceRuntime(createTestRuntime({ tasks: tierRepository() }));
    const response = await handoffRoute(handoffRequest("docs-page"), taskParams("docs-page"));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { prompt: string; format: string; tier: string; ready: boolean };
    expect(json.format).toBe("markdown");
    expect(json.tier).toBe("LOW");
    expect(json.ready).toBe(true);
    expect(json.prompt).toContain("# Handoff prompt: Docs page");
    expect(json.prompt).toContain("**Risk tier:** LOW");
    expect(json.prompt).toContain("## Acceptance criteria");
    expect(json.prompt).toContain(HANDOFF_FOOTER);
    expect(json.prompt).not.toContain("Audit ID");
  });

  it("MEDIUM: 200 immediately, with the peer-review note", async () => {
    setGovernanceRuntime(createTestRuntime({ tasks: tierRepository() }));
    const response = await handoffRoute(handoffRequest("profile-crud"), taskParams("profile-crud"));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { prompt: string; tier: string; ready: boolean };
    expect(json.tier).toBe("MEDIUM");
    expect(json.ready).toBe(true);
    expect(json.prompt).toContain("peer review is required before merge");
    expect(json.prompt).toContain(HANDOFF_FOOTER);
  });

  it("HIGH unapproved: 409 APPROVAL_REQUIRED with no prompt body", async () => {
    const response = await handoffRoute(handoffRequest("authentication"), taskParams("authentication"));
    expect(response.status).toBe(409);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json.code).toBe("APPROVAL_REQUIRED");
    expect(json.tier).toBe("HIGH");
    expect(json.ready).toBe(false);
    expect(json).not.toHaveProperty("prompt");
  });

  it("HIGH approved through the real gate: 200 with mitigations, rationale, audit id, and entry hash", async () => {
    const task = await runtime.tasks.findTask("authentication");
    expect(task).not.toBeNull();
    const approve = await approveRoute(
      jsonRequest(
        "http://localhost/api/tasks/authentication/approve",
        {
          rationale: "Threat model reviewed; cookie and rate-limit controls acknowledged.",
          selectedMitigations: task!.recommendedMitigations,
        },
        sessionHeaders("security_reviewer"),
      ),
      taskParams("authentication"),
    );
    expect(approve.status).toBe(200);
    const entries = await runtime.ledger.list();
    const entry = entries.find((e) => e.taskId === "authentication");
    expect(entry).toBeDefined();

    const response = await handoffRoute(handoffRequest("authentication"), taskParams("authentication"));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { prompt: string; tier: string; ready: boolean };
    expect(json.ready).toBe(true);
    expect(json.tier).toBe("HIGH");
    expect(json.prompt).toContain("Reviewer rationale:");
    expect(json.prompt).toContain("Threat model reviewed; cookie and rate-limit controls acknowledged.");
    for (const mitigation of task!.recommendedMitigations) {
      expect(json.prompt).toContain(mitigation);
    }
    expect(json.prompt).toContain(`Audit ID: \`${entry!.id}\``);
    expect(json.prompt).toContain(`Audit entry hash (sha256): \`${entry!.entryHash}\``);
    expect(json.prompt).toContain("security_reviewer");
    expect(json.prompt).toContain("Acceptance criteria");
    expect(json.prompt).toContain(HANDOFF_FOOTER);
  });

  it("HIGH rejected: stays locked (409)", async () => {
    const task = await runtime.tasks.findTask("payment-integration");
    await approveRoute(
      jsonRequest(
        "http://localhost/api/tasks/payment-integration/reject",
        { rationale: "Not acceptable without a webhook design.", selectedMitigations: [] },
        sessionHeaders("security_reviewer"),
      ),
      taskParams("payment-integration"),
    );
    expect(task).not.toBeNull();
    const response = await handoffRoute(handoffRequest("payment-integration"), taskParams("payment-integration"));
    expect(response.status).toBe(409);
  });
});

describe("handoff ledger lookups use the real ledger", () => {
  it("a fresh runtime has no approval, so HIGH stays locked", async () => {
    setGovernanceRuntime({ ...createTestRuntime(), ledger: new InMemoryAuditLedgerStore(), sideEffects: stubSideEffects() });
    const response = await handoffRoute(handoffRequest("authorization-system"), taskParams("authorization-system"));
    expect(response.status).toBe(409);
  });
});

describe("GET /api/tasks/[id]/handoff — AI configuration (finalization)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 503 AI_NOT_CONFIGURED when no AI key is set and the test mock is off", async () => {
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_PROVIDER", "openai");
    setGovernanceRuntime({ ...createTestRuntime({ tasks: tierRepository() }), ledger: runtime.ledger, sideEffects: stubSideEffects() });

    const res = await handoffRoute(handoffRequest("docs-page"), taskParams("docs-page"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("AI_NOT_CONFIGURED");
    expect(body.error).toMatch(/not configured/i);
  });
});
