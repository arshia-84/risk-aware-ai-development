// Phase 7 persistence regression suite.
//
// Covers the `TASK_NOT_FOUND` root-cause fix end to end:
//   (a) analyze (no DB) -> simulated restart -> handoff/approve still work;
//   (b) analyze while the DB is down, then the DB comes up (Prisma mode with
//       an empty database) -> handoff still returns 200 via the local
//       registry fallback in `findTask`;
//   (c) database-mode analyze persists Project + TaskComponent rows owned by
//       the signed-in user, and a failed DB write fails the request loudly
//       instead of silently falling back;
//   (d) approving writes an `ApprovalAuditLog` row tied to the project and
//       the acting user (`projectId` + `actorUserId` columns).
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSessionActor } from "@lib/auth/session";
import { POST as analyzeRoute } from "@/app/api/projects/analyze/route";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { GET as handoffRoute } from "@/app/api/tasks/[id]/handoff/route";
import { createPrismaAuditLedgerStore, type PrismaLikeClient } from "@lib/audit/prismaStore";
import type { Role } from "@lib/auth/rbac";
import {
  clearAnalyzedGovernanceTasks,
  loadAnalyzedTasksFromDisk,
} from "@lib/governance/taskRegistry";
import {
  PersistenceError,
  persistAnalyzedProject,
} from "@lib/governance/persistAnalysis";
import {
  createLocalProjectRepository,
  createPrismaProjectRepository,
} from "@lib/governance/projects";
import { createPrismaTaskRepository } from "@lib/governance/prismaTasks";
import {
  createLocalGovernanceRuntime,
  getGovernanceRuntime,
  resetGovernanceRuntime,
  resolveProjectRepository,
  setGovernanceRuntime,
  type GovernanceRuntime,
} from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import type { AnalyzedComponent } from "@lib/risk/types";
import { getRequest, jsonRequest, stubSideEffects, taskParams } from "./helpers";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const ENV_KEYS = [
  "DATABASE_URL",
  "GOVERNANCE_AUDIT_STORE",
  "GOVERNANCE_AUDIT_LEDGER_PATH",
  "GOVERNANCE_ANALYZED_TASKS_PATH",
  "GOVERNANCE_PROJECTS_PATH",
  "REDIS_URL",
  "ALLOW_DEV_IMPERSONATION",
] as const;

const savedEnv: Record<string, string | undefined> = {};
let tmpDir: string;

function signIn(id: string, email: string, role: Role): void {
  vi.mocked(readSessionActor).mockResolvedValue({ id, email, role });
}

function signOut(): void {
  vi.mocked(readSessionActor).mockResolvedValue(null);
}

const PROMPT =
  "Build a project management application with user authentication, team management, task management, and payment integration.";

// ---------------------------------------------------------------------------
// Fake Prisma client (in-memory, with FK-style checks on audit creates)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function makeFakePrisma() {
  const usersByEmail = new Map<string, Row>();
  const projects = new Map<string, Row>();
  const tasks = new Map<string, Row>();
  const auditRows: Row[] = [];

  const fake = {
    usersByEmail,
    projects,
    tasks,
    auditRows,
    failProjectUpsert: false,

    seedUser(row: Row) {
      usersByEmail.set(String(row.email), row);
    },
    seedProject(row: Row) {
      projects.set(String(row.id), { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...row });
    },
    seedTask(row: Row) {
      tasks.set(String(row.id), row);
    },

    async $queryRawUnsafe() {
      return [{ "?column?": 1 }];
    },
    async $disconnect() {},

    user: {
      async findUnique({ where }: { where: { email?: string; id?: string } }) {
        if (where.email) return usersByEmail.get(where.email) ?? null;
        if (where.id) return [...usersByEmail.values()].find((u) => u.id === where.id) ?? null;
        return null;
      },
    },

    project: {
      serialize(row: Row) {
        return {
          ...row,
          components: [...tasks.values()].filter((task) => task.projectId === row.id),
        };
      },
      async upsert({ where, update, create }: { where: { id: string }; update: Row; create: Row }) {
        if (fake.failProjectUpsert) throw new Error("connection lost: terminating connection due to administrator command");
        const existing = projects.get(where.id);
        const row = existing
          ? { ...existing, ...update, updatedAt: new Date().toISOString() }
          : { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...create };
        projects.set(where.id, row);
        return fake.project.serialize(row);
      },
      async findMany(args: { where?: Row; include?: unknown } = {}) {
        let rows = [...projects.values()];
        const where = args.where ?? {};
        if (typeof where.ownerId === "string") {
          rows = rows.filter((row) => row.ownerId === where.ownerId);
        }
        const ownerFilter = where.owner as { email?: string } | undefined;
        if (ownerFilter?.email) {
          const owner = usersByEmail.get(ownerFilter.email);
          rows = owner ? rows.filter((row) => row.ownerId === owner.id) : [];
        }
        return rows.map((row) => fake.project.serialize(row));
      },
      async findUnique({ where }: { where: { id: string } }) {
        const row = projects.get(where.id);
        return row ? fake.project.serialize(row) : null;
      },
      async delete({ where }: { where: { id: string } }) {
        projects.delete(where.id);
        for (const [taskId, task] of tasks) {
          if (task.projectId === where.id) tasks.delete(taskId);
        }
        return {};
      },
    },

    taskComponent: {
      async upsert({ where, update, create }: { where: { id: string }; update: Row; create: Row }) {
        const existing = tasks.get(where.id);
        const row = existing ? { ...existing, ...update } : { ...create };
        tasks.set(where.id, row);
        return row;
      },
      async findUnique({ where }: { where: { id: string } }) {
        return tasks.get(where.id) ?? null;
      },
      async findMany(args: { where?: Row } = {}) {
        const projectId = args.where?.projectId;
        const rows = [...tasks.values()];
        return typeof projectId === "string" ? rows.filter((task) => task.projectId === projectId) : rows;
      },
      async update({ where, data }: { where: { id: string }; data: Row }) {
        const existing = tasks.get(where.id);
        if (!existing) throw new Error(`TaskComponent ${where.id} not found`);
        const row = { ...existing, ...data };
        tasks.set(where.id, row);
        return row;
      },
    },

    approvalAuditLog: {
      async create({ data }: { data: Row }) {
        // Mirror the real foreign keys: audit rows must reference real rows.
        if (!tasks.has(String(data.taskId))) throw new Error("FK violation: taskId references a missing TaskComponent");
        const actorExists = [...usersByEmail.values()].some((user) => user.id === data.actorUserId);
        if (!actorExists) throw new Error("FK violation: actorUserId references a missing User");
        if (data.projectId && !projects.has(String(data.projectId))) {
          throw new Error("FK violation: projectId references a missing Project");
        }
        auditRows.push({ ...data });
        return data;
      },
      async findMany() {
        return auditRows
          .map((row: Row) => ({ ...row, task: { projectId: tasks.get(String(row.taskId))?.projectId ?? null } }))
          .sort((a, b) =>
            String((a as Row).createdAt).localeCompare(String((b as Row).createdAt)) ||
            String((a as Row).id).localeCompare(String((b as Row).id)),
          );
      },
    },
  };

  return fake;
}

type FakePrisma = ReturnType<typeof makeFakePrisma>;

function prismaRuntime(fake: FakePrisma): GovernanceRuntime {
  const client = fake as unknown as PrismaLikeClient;
  // Mirror real startup: the Prisma runtime hydrates the local registry.
  loadAnalyzedTasksFromDisk(process.env);
  return {
    tasks: createPrismaTaskRepository(client, process.env),
    ledger: createPrismaAuditLedgerStore(client),
    sideEffects: stubSideEffects(),
    mode: "prisma",
    projects: createPrismaProjectRepository(client, {
      fallback: createLocalProjectRepository({ env: process.env }),
      env: process.env,
    }),
    info: () => ({ mode: "prisma", ledger: { kind: "prisma", description: "fake", durable: true }, taskSource: "database", note: "fake prisma" }),
  };
}

function makeComponent(id: string, riskLevel: AnalyzedComponent["riskLevel"]): AnalyzedComponent {
  return {
    id,
    title: `Task ${id}`,
    domain: "security",
    category: "SECURITY",
    affectedLayers: ["backend"],
    riskDimensions: {
      dataSensitivity: 50,
      authAuthzImpact: 80,
      financialBillingExposure: 10,
      infraSchemaMutation: 20,
      externalApiBlastRadius: 30,
    },
    whyRisky: "Because reasons.",
    whatCouldGoWrong: "Things break.",
    recommendedAction: "Review carefully.",
    riskScore: riskLevel === "HIGH" ? 90 : 40,
    riskLevel,
    status: "PENDING",
    policyOverride: null,
    recommendedMitigations: ["Input validation & boundary enforcement"],
  };
}

beforeEach(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  await resetRateLimitsForTests();
  signOut();
});

afterEach(async () => {
  setGovernanceRuntime(null);
  await resetGovernanceRuntime();
  clearAnalyzedGovernanceTasks(false);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function useTempLocalEnv(): Promise<string> {
  tmpDir = await mkdtemp(path.join(tmpdir(), "raad-p7-"));
  delete process.env.DATABASE_URL;
  process.env.GOVERNANCE_AUDIT_STORE = "file";
  process.env.GOVERNANCE_AUDIT_LEDGER_PATH = path.join(tmpDir, "audit-ledger.json");
  process.env.GOVERNANCE_ANALYZED_TASKS_PATH = path.join(tmpDir, "analyzed-tasks.json");
  process.env.GOVERNANCE_PROJECTS_PATH = path.join(tmpDir, "projects.json");
  process.env.REDIS_URL = "";
  delete process.env.ALLOW_DEV_IMPERSONATION;
  clearAnalyzedGovernanceTasks(true);
  return tmpDir;
}

describe("TASK_NOT_FOUND regression (a): analyze -> restart -> handoff/approve", () => {
  it("local file persistence survives a simulated process restart", async () => {
    const dir = await useTempLocalEnv();
    const owner = { id: "user-restart-dev", email: "restart-dev@example.com" };

    const runtime1 = createLocalGovernanceRuntime(process.env);
    setGovernanceRuntime(runtime1);

    signIn(owner.id, owner.email, "developer");
    const analyzeRes = await analyzeRoute(
      jsonRequest("http://localhost/api/projects/analyze", {
        prompt: PROMPT,
        projectId: "proj-restart-a",
        projectName: "Restart Project",
      }),
    );
    expect(analyzeRes.status).toBe(200);
    const analyzed = (await analyzeRes.json()) as {
      projectId: string;
      persisted: string;
      components: Array<{ id: string; riskLevel: string }>;
    };
    expect(analyzed.persisted).toBe("local-registry");
    expect(existsSync(path.join(dir, "analyzed-tasks.json"))).toBe(true);
    expect(existsSync(path.join(dir, "projects.json"))).toBe(true);

    const high = analyzed.components.find((c) => c.riskLevel === "HIGH");
    const nonHigh = analyzed.components.find((c) => c.riskLevel !== "HIGH");
    expect(high).toBeDefined();
    expect(nonHigh).toBeDefined();

    // --- simulated restart: drop every in-memory copy, build a new runtime ---
    clearAnalyzedGovernanceTasks(false);
    expect(loadAnalyzedTasksFromDisk(process.env)).toBeGreaterThanOrEqual(analyzed.components.length);
    setGovernanceRuntime(null);
    await resetGovernanceRuntime();
    const runtime2 = createLocalGovernanceRuntime(process.env);
    setGovernanceRuntime(runtime2);

    // The project is listed for its owner after the restart.
    const projects = await resolveProjectRepository(runtime2).listForUser(owner);
    expect(projects.map((p) => p.id)).toContain("proj-restart-a");
    expect(projects.find((p) => p.id === "proj-restart-a")?.taskCount).toBe(analyzed.components.length);
    // Phase P1: the analysis lifecycle survives the restart too (projects.json).
    const restarted = projects.find((p) => p.id === "proj-restart-a");
    expect(restarted?.analysisStatus).toBe("ANALYZED");
    expect(restarted?.analyzedAt).toBeTruthy();

    // LOW/MEDIUM handoff works immediately after restart.
    signIn(owner.id, owner.email, "developer");
    const handoffNonHigh = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${nonHigh!.id}/handoff`),
      taskParams(nonHigh!.id),
    );
    expect(handoffNonHigh.status).toBe(200);

    // HIGH is locked until approved — and approval still works after restart.
    const handoffHighLocked = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${high!.id}/handoff`),
      taskParams(high!.id),
    );
    expect(handoffHighLocked.status).toBe(409);

    const task = await runtime2.tasks.findTask(high!.id);
    expect(task).not.toBeNull();
    signIn("user-restart-reviewer", "restart-reviewer@example.com", "security_reviewer");
    const approveRes = await approveRoute(
      jsonRequest(`http://localhost/api/tasks/${high!.id}/approve`, {
        rationale: "Threat model reviewed after restart; controls verified.",
        selectedMitigations: task!.recommendedMitigations,
      }),
      taskParams(high!.id),
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as { entry: { id: string; projectId: string; actorUserId?: string } };
    expect(approveBody.entry.projectId).toBe("proj-restart-a");
    expect(approveBody.entry.actorUserId).toBe("user-restart-reviewer");

    signIn(owner.id, owner.email, "developer");
    const handoffHigh = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${high!.id}/handoff`),
      taskParams(high!.id),
    );
    expect(handoffHigh.status).toBe(200);
    const handoffBody = (await handoffHigh.json()) as { prompt: string };
    expect(handoffBody.prompt).toContain(`Audit ID: \`${approveBody.entry.id}\``);
  });
});

describe("TASK_NOT_FOUND regression (b): DB-down analyze -> DB-up handoff", () => {
  it("Prisma-mode findTask falls back to the local registry before returning 404", async () => {
    await useTempLocalEnv();
    signIn("user-fallback-dev", "fallback-dev@example.com", "developer");
    setGovernanceRuntime(createLocalGovernanceRuntime(process.env));

    const analyzeRes = await analyzeRoute(
      jsonRequest("http://localhost/api/projects/analyze", {
        prompt: PROMPT,
        projectId: "proj-fallback-a",
        projectName: "Fallback Project",
      }),
    );
    expect(analyzeRes.status).toBe(200);
    const analyzed = (await analyzeRes.json()) as {
      components: Array<{ id: string; riskLevel: string }>;
    };
    const nonHigh = analyzed.components.find((c) => c.riskLevel !== "HIGH");
    expect(nonHigh).toBeDefined();

    // --- the database comes up: Prisma mode with a completely empty DB ---
    const emptyFake = makeFakePrisma();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setGovernanceRuntime(prismaRuntime(emptyFake));

    const found = await (await getGovernanceRuntime()).tasks.findTask(nonHigh!.id);
    expect(found).not.toBeNull();
    expect(found!.projectId).toBe("proj-fallback-a");

    const handoffRes = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${nonHigh!.id}/handoff`),
      taskParams(nonHigh!.id),
    );
    expect(handoffRes.status).toBe(200);
    const body = (await handoffRes.json()) as { prompt: string; tier: string };
    expect(body.tier).toBe(nonHigh!.riskLevel);
    expect(body.prompt).toContain("Handoff prompt");
    expect(warnSpy.mock.calls.flat().join(" ")).toContain("local registry fallback");
  });
});

describe("database-mode analyze persistence", () => {
  it("persists Project + TaskComponent rows owned by the logged-in user", async () => {
    process.env.DATABASE_URL = "postgresql://fake-host:5432/fake";
    const fake = makeFakePrisma();
    fake.seedUser({ id: "user-db-dev", email: "dev@db.example", role: "developer" });
    setGovernanceRuntime(prismaRuntime(fake));
    signIn("user-db-dev", "dev@db.example", "developer");

    const res = await analyzeRoute(
      analyzeJson({ projectName: "DB Project" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      projectId: string;
      persisted: string;
      components: Array<{ id: string }>;
    };
    expect(body.persisted).toBe("database");
    expect(body.projectId).toBeTruthy();

    const projectRow = fake.projects.get(body.projectId);
    expect(projectRow?.ownerId).toBe("user-db-dev");
    expect(projectRow).not.toHaveProperty("repoUrl");
    expect(projectRow).not.toHaveProperty("overallRiskScore");
    expect(projectRow).not.toHaveProperty("status");

    const taskRows = [...fake.tasks.values()].filter((task) => task.projectId === body.projectId);
    expect(taskRows).toHaveLength(body.components.length);
    for (const component of body.components) {
      expect(fake.tasks.get(component.id)?.projectId).toBe(body.projectId);
    }

    // Listing through the Prisma repository is scoped to that owner.
    const listed = await resolveProjectRepository(await getGovernanceRuntime()).listForUser({
      id: "user-db-dev",
      email: "dev@db.example",
    });
    expect(listed.map((p) => p.id)).toContain(body.projectId);
    const others = await resolveProjectRepository(await getGovernanceRuntime()).listForUser({
      id: "user-db-other",
      email: "other@db.example",
    });
    // The defensive local mirror is owner-scoped too.
    expect(others.map((p) => p.id)).not.toContain(body.projectId);
  });

  it("fails loudly (500 PERSISTENCE_FAILED) when the database write fails — no silent local fallback", async () => {
    process.env.DATABASE_URL = "postgresql://fake-host:5432/fake";
    const fake = makeFakePrisma();
    fake.seedUser({ id: "user-db-dev", email: "dev@db.example", role: "developer" });
    fake.failProjectUpsert = true;
    const runtime = prismaRuntime(fake);
    setGovernanceRuntime(runtime);
    signIn("user-db-dev", "dev@db.example", "developer");

    const res = await analyzeRoute(analyzeJson({ projectId: "proj-db-fail" }));
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code?: string; detail?: string };
    expect(body.code).toBe("PERSISTENCE_FAILED");
    expect(body.detail).toContain("Failed to persist");

    // Unit level: the persistence bridge itself throws, it does not fall back.
    await expect(
      persistAnalyzedProject(
        runtime,
        {
          prompt: PROMPT,
          components: [makeComponent("unit-fail-task", "HIGH")],
          owner: { id: "user-db-dev", email: "dev@db.example" },
        },
        process.env,
      ),
    ).rejects.toBeInstanceOf(PersistenceError);
  });

  it("requires a signed-in owner in database mode (401 AUTH_REQUIRED)", async () => {
    process.env.DATABASE_URL = "postgresql://fake-host:5432/fake";
    const fake = makeFakePrisma();
    setGovernanceRuntime(prismaRuntime(fake));
    signOut();

    const res = await analyzeRoute(analyzeJson({ projectId: "proj-db-anon" }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("AUTH_REQUIRED");
    expect(fake.projects.size).toBe(0);
  });

  it("fails loudly when DATABASE_URL is set but Prisma is unavailable", async () => {
    process.env.DATABASE_URL = "postgresql://down-host:5432/fake";
    const localRuntime = createTestLocalRuntime();
    await expect(
      persistAnalyzedProject(
        localRuntime,
        {
          prompt: PROMPT,
          components: [makeComponent("unit-down-task", "LOW")],
          owner: { id: "user-x", email: "x@example.com" },
        },
        process.env,
      ),
    ).rejects.toMatchObject({ status: 500, code: "PERSISTENCE_FAILED" });
  });

  it("retries the Prisma probe on the write path when the cached runtime is local (cold-start self-heal)", async () => {
    // Simulate a cold-start probe timeout: the cached runtime handed to the
    // persistence layer is the local fallback, even though DATABASE_URL is set.
    process.env.DATABASE_URL = "postgresql://user:pass@ep-warmed-pooler.neon.tech/db";
    const localRuntime = createTestLocalRuntime();

    // The Worker has since warmed up: the retry probe succeeds. Setting the
    // injected runtime makes `rebuildGovernanceRuntime` return a Prisma
    // runtime (mirroring a successful re-probe after the cold start).
    const fake = makeFakePrisma();
    setGovernanceRuntime(prismaRuntime(fake));

    const outcome = await persistAnalyzedProject(
      localRuntime,
      {
        prompt: PROMPT,
        components: [makeComponent("unit-retry-task", "LOW")],
        owner: { id: "user-x", email: "x@example.com" },
      },
      process.env,
    );

    // The retry succeeded: the project was persisted to the (fake) database,
    // not the local registry.
    expect(outcome.persisted).toBe("database");
    expect(fake.projects.size).toBe(1);
    expect([...fake.tasks.values()].some((t) => t.id === "unit-retry-task")).toBe(true);
  });
});

function createTestLocalRuntime(): GovernanceRuntime {
  const runtime = createLocalGovernanceRuntime({ ...process.env, GOVERNANCE_AUDIT_STORE: "memory" });
  return runtime;
}

function analyzeJson(extra: Record<string, unknown>) {
  return jsonRequest("http://localhost/api/projects/analyze", { prompt: PROMPT, ...extra });
}

describe("approve writes an audit row tied to project + actor (Prisma columns)", () => {
  it("stores projectId and actorUserId on the ApprovalAuditLog row", async () => {
    process.env.DATABASE_URL = "postgresql://fake-host:5432/fake";
    const fake = makeFakePrisma();
    fake.seedUser({ id: "user-db-reviewer", email: "reviewer@db.example", role: "security_reviewer" });
    fake.seedUser({ id: "user-db-dev", email: "dev@db.example", role: "developer" });
    fake.seedProject({ id: "proj-db-1", name: "DB Project", description: PROMPT, ownerId: "user-db-dev" });
    fake.seedTask({
      id: "task-db-high",
      projectId: "proj-db-1",
      title: "Payments",
      category: "PAYMENTS",
      riskLevel: "HIGH",
      riskScore: 90,
      status: "BLOCKED_APPROVAL",
      mitigations: JSON.stringify(["Verify raw-body webhook HMAC signatures"]),
    });
    setGovernanceRuntime(prismaRuntime(fake));
    signIn("user-db-reviewer", "reviewer@db.example", "security_reviewer");

    const res = await approveRoute(
      jsonRequest("http://localhost/api/tasks/task-db-high/approve", {
        rationale: "HMAC verification reviewed with the payments team.",
        selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
      }),
      taskParams("task-db-high"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entry: { actorUserId?: string; projectId: string } };
    expect(body.entry.actorUserId).toBe("user-db-reviewer");
    expect(body.entry.projectId).toBe("proj-db-1");

    expect(fake.auditRows).toHaveLength(1);
    const row = fake.auditRows[0];
    expect(row.taskId).toBe("task-db-high");
    expect(row.projectId).toBe("proj-db-1");
    expect(row.actorUserId).toBe("user-db-reviewer");
    expect(fake.tasks.get("task-db-high")?.status).toBe("APPROVED");
  });
});

describe("project listing scoping (repository level)", () => {
  it("Prisma listForUser / getForUser only return the owner's projects", async () => {
    const fake = makeFakePrisma();
    fake.seedUser({ id: "user-a", email: "a@db.example", role: "developer" });
    fake.seedUser({ id: "user-b", email: "b@db.example", role: "developer" });
    fake.seedProject({ id: "proj-a", name: "A", ownerId: "user-a" });
    fake.seedProject({ id: "proj-b", name: "B", ownerId: "user-b" });
    fake.seedTask({ id: "task-a1", projectId: "proj-a", title: "A task", riskLevel: "LOW", riskScore: 10, mitigations: "[]" });

    const repository = createPrismaProjectRepository(fake as unknown as PrismaLikeClient, {
      fallback: createLocalProjectRepository({ env: { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" } }),
    });

    const forA = await repository.listForUser({ id: "user-a", email: "a@db.example" });
    expect(forA.map((p) => p.id)).toEqual(["proj-a"]);
    expect(forA[0].highestRiskLevel).toBe("LOW");
    expect(await repository.getForUser("proj-b", { id: "user-a", email: "a@db.example" })).toBeNull();
    expect((await repository.getForUser("proj-a", { id: "user-a", email: "a@db.example" }))?.id).toBe("proj-a");
  });
});
