// Phase P1 — cached handoff prompts.
//
// The prompt is generated at most once per task: the first request generates it
// (AI) and persists it on the task; every later request returns the stored text
// with `cached: true` and NEVER calls the AI. `?regenerate=true` is admin-only.
//
// The "no AI fetch" assertion is behavioural: after the first request the test
// turns the AI off (`ALLOW_MOCK_AI=false`, no provider keys), so any attempt to
// regenerate would answer 503 AI_NOT_CONFIGURED instead of 200.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as handoffRoute } from "@/app/api/tasks/[id]/handoff/route";
import {
  clearAnalyzedGovernanceTasks,
  loadAnalyzedTasksFromDisk,
  registerAnalyzedGovernanceTasks,
} from "@lib/governance/taskRegistry";
import { resetGovernanceRuntime, setGovernanceRuntime } from "@lib/governance/runtime";
import { type GovernanceTask, type GovernanceTaskRepository } from "@lib/governance/tasks";
import { createTestRuntime, FixtureTaskRepository, getRequest, taskParams } from "../governance/helpers";
import { sessionHeaders } from "../auth/testSession";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

interface CachingRepository extends GovernanceTaskRepository {
  saves: number;
  state: Record<string, GovernanceTask>;
}

/** One LOW and one MEDIUM task; prompts are cached in `state` like the DB column. */
function cachingRepository(): CachingRepository {
  const state: Record<string, GovernanceTask> = {
    "cache-low": {
      id: "cache-low",
      projectId: "proj-cache",
      title: "Docs page",
      prompt: "Add a static documentation page for the health endpoint.",
      riskLevel: "LOW",
      riskScore: 18,
      recommendedMitigations: ["Input validation & boundary enforcement"],
      source: "database",
    },
    "cache-medium": {
      id: "cache-medium",
      projectId: "proj-cache",
      title: "Profile CRUD",
      prompt: "Implement profile create, read, update, and delete pages.",
      riskLevel: "MEDIUM",
      riskScore: 57,
      recommendedMitigations: ["Rate limiting"],
      source: "database",
    },
  };

  const repository: CachingRepository = {
    kind: "database",
    state,
    saves: 0,
    async findTask(taskId) {
      return state[taskId] ?? null;
    },
    async resolveActor(actor) {
      return { id: actor.id, email: actor.email, role: actor.role };
    },
    async setTaskStatus() {
      return false;
    },
    async saveHandoffPrompt(taskId, prompt, generatedAt) {
      const current = state[taskId];
      if (!current) return false;
      repository.saves += 1;
      state[taskId] = { ...current, handoffPrompt: prompt, handoffGeneratedAt: generatedAt };
      return true;
    },
  };
  return repository;
}

function handoff(taskId: string, query = "") {
  return handoffRoute(
    getRequest(`http://localhost/api/tasks/${taskId}/handoff${query}`, sessionHeaders("developer")),
    taskParams(taskId),
  );
}

let repository: CachingRepository;

beforeEach(() => {
  repository = cachingRepository();
  setGovernanceRuntime(createTestRuntime({ tasks: repository }));
});

afterEach(async () => {
  setGovernanceRuntime(null);
  await resetGovernanceRuntime();
  clearAnalyzedGovernanceTasks(false);
  vi.unstubAllEnvs();
});

describe("GET /api/tasks/[id]/handoff — cached prompts", () => {
  it("generates once, then serves the cached prompt without touching the AI", async () => {
    const first = await handoff("cache-low");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      prompt: string;
      cached: boolean;
      stored: boolean;
      generatedAt: string;
      ready: boolean;
    };
    expect(firstBody.ready).toBe(true);
    expect(firstBody.cached).toBe(false);
    expect(firstBody.stored).toBe(true);
    expect(firstBody.prompt).toContain("# Handoff prompt: Docs page");
    expect(repository.saves).toBe(1);
    expect(repository.state["cache-low"].handoffPrompt).toBe(firstBody.prompt);

    // The AI is now unavailable: only the cache can answer.
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_PROVIDER", "kaya");

    const second = await handoff("cache-low");
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      prompt: string;
      cached: boolean;
      generatedAt: string;
    };
    expect(secondBody.cached).toBe(true);
    expect(secondBody.prompt).toBe(firstBody.prompt);
    expect(secondBody.generatedAt).toBe(firstBody.generatedAt);
    // No second generation and no second write.
    expect(repository.saves).toBe(1);
  });

  it("would fail loudly if the cache were bypassed (proves the 200 above is the cache)", async () => {
    vi.stubEnv("ALLOW_MOCK_AI", "false");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_PROVIDER", "kaya");

    const response = await handoff("cache-medium");
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("AI_NOT_CONFIGURED");
    expect(repository.saves).toBe(0);
  });

  it("caches MEDIUM prompts independently per task", async () => {
    expect((await handoff("cache-medium")).status).toBe(200);
    expect((await handoff("cache-low")).status).toBe(200);
    expect(repository.saves).toBe(2);
    expect(repository.state["cache-medium"].handoffPrompt).toContain("Profile CRUD");
    expect(repository.state["cache-low"].handoffPrompt).toContain("Docs page");
  });

  it("refuses ?regenerate=true for a developer (403 FORBIDDEN) and keeps the cache", async () => {
    const first = (await (await handoff("cache-low")).json()) as { prompt: string };
    const regenerate = await handoff("cache-low", "?regenerate=true");
    expect(regenerate.status).toBe(403);
    expect(((await regenerate.json()) as { code: string }).code).toBe("FORBIDDEN");
    expect(repository.state["cache-low"].handoffPrompt).toBe(first.prompt);
    expect(repository.saves).toBe(1);
  });

  it("allows an admin to regenerate, replacing the cached prompt", async () => {
    const first = (await (await handoff("cache-low")).json()) as { prompt: string };

    const response = await handoffRoute(
      getRequest("http://localhost/api/tasks/cache-low/handoff?regenerate=true", sessionHeaders("admin")),
      taskParams("cache-low"),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { prompt: string; cached: boolean; stored: boolean };
    expect(body.cached).toBe(false);
    expect(body.stored).toBe(true);
    expect(repository.saves).toBe(2);
    expect(repository.state["cache-low"].handoffPrompt).toBe(body.prompt);
    expect(body.prompt).toContain("# Handoff prompt: Docs page");
    // The stored text was replaced by a freshly generated prompt.
    expect(repository.saves).toBe(2);
    void first;
  });

  it("still enforces the HIGH-risk approval gate before any cache hit", async () => {
    // A HIGH task with a prompt already cached but no approval must stay locked.
    repository.state["cache-high"] = {
      id: "cache-high",
      projectId: "proj-cache",
      title: "Payment integration",
      prompt: "Implement billing webhook verification.",
      riskLevel: "HIGH",
      riskScore: 94,
      recommendedMitigations: ["Verify raw-body webhook HMAC signatures"],
      source: "database",
      handoffPrompt: "# Handoff prompt: stale\n\nshould never be served",
    };

    const response = await handoff("cache-high");
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; prompt?: string };
    expect(body.code).toBe("APPROVAL_REQUIRED");
    expect(body.prompt).toBeUndefined();
  });
});

describe("cached handoff prompts — local (no-DB) registry", () => {
  it("persists the generated prompt to the analyzed-task registry and reuses it after a restart", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "raad-p1-handoff-"));
    const env = {
      ...process.env,
      GOVERNANCE_AUDIT_STORE: "file",
      GOVERNANCE_ANALYZED_TASKS_PATH: path.join(dir, "analyzed-tasks.json"),
      GOVERNANCE_PROJECTS_PATH: path.join(dir, "projects.json"),
    } as NodeJS.ProcessEnv;

    try {
      const now = new Date().toISOString();
      clearAnalyzedGovernanceTasks(true, env);
      registerAnalyzedGovernanceTasks(
        [
          {
            id: "local-cache-task",
            projectId: "proj-local",
            title: "Docs page",
            prompt: "Add a static documentation page for the health endpoint.",
            riskLevel: "LOW",
            riskScore: 18,
            recommendedMitigations: ["Input validation & boundary enforcement"],
            source: "local-registry",
            status: "PENDING",
            createdAt: now,
            updatedAt: now,
          },
        ],
        env,
      );

      setGovernanceRuntime(createTestRuntime({ tasks: new FixtureTaskRepository(env), env }));
      const first = await handoff("local-cache-task");
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { prompt: string; cached: boolean; stored: boolean };
      expect(firstBody.cached).toBe(false);
      expect(firstBody.stored).toBe(true);

      // --- simulated restart: drop memory, reload the registry from disk ---
      clearAnalyzedGovernanceTasks(false, env);
      loadAnalyzedTasksFromDisk(env);
      setGovernanceRuntime(createTestRuntime({ tasks: new FixtureTaskRepository(env), env }));

      vi.stubEnv("ALLOW_MOCK_AI", "false");
      vi.stubEnv("GEMINI_API_KEY", "");
      vi.stubEnv("OPENAI_API_KEY", "");
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      vi.stubEnv("AI_PROVIDER", "kaya");

      const second = await handoff("local-cache-task");
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as { prompt: string; cached: boolean };
      expect(secondBody.cached).toBe(true);
      expect(secondBody.prompt).toBe(firstBody.prompt);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
