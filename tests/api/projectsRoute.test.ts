// Phase 7 dashboard API tests: project listing/detail/delete scoping,
// audit export scoping, and handoff availability from analyzed projects.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSessionActor } from "@lib/auth/session";
import { POST as analyzeRoute } from "@/app/api/projects/analyze/route";
import { GET as projectDetailRoute, DELETE as projectDeleteRoute } from "@/app/api/projects/[id]/route";
import { GET as projectsListRoute } from "@/app/api/projects/route";
import { GET as auditRoute } from "@/app/api/projects/[id]/audit/route";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { GET as handoffRoute } from "@/app/api/tasks/[id]/handoff/route";
import type { Role } from "@lib/auth/rbac";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/taskRegistry";
import { clearLocalProjectsForTests } from "@lib/governance/projects";
import { getGovernanceRuntime, resetGovernanceRuntime, setGovernanceRuntime } from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { createTestRuntime, getRequest, jsonRequest, taskParams } from "../governance/helpers";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const USER_A = { id: "user-a", email: "a@example.com", role: "developer" as Role };
const USER_B = { id: "user-b", email: "b@example.com", role: "developer" as Role };
const REVIEWER = { id: "user-reviewer", email: "reviewer@example.com", role: "security_reviewer" as Role };

const PROMPT =
  "Build a project management application with user authentication, team management, task management, and payment integration.";

function signIn(user: { id: string; email: string; role: Role }): void {
  vi.mocked(readSessionActor).mockResolvedValue(user);
}

function signOut(): void {
  vi.mocked(readSessionActor).mockResolvedValue(null);
}

const savedEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const key of ["GOVERNANCE_AUDIT_STORE", "DATABASE_URL"] as const) savedEnv[key] = process.env[key];
  // Memory mode everywhere: no cwd `.governance/*.json` leakage between tests.
  process.env.GOVERNANCE_AUDIT_STORE = "memory";
  delete process.env.DATABASE_URL;
  await resetRateLimitsForTests();
  clearAnalyzedGovernanceTasks(true, { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" });
  clearLocalProjectsForTests();
  signOut();
  setGovernanceRuntime(createTestRuntime());
});

afterEach(async () => {
  setGovernanceRuntime(null);
  await resetGovernanceRuntime();
  clearAnalyzedGovernanceTasks(false);
  clearLocalProjectsForTests();
  for (const key of ["GOVERNANCE_AUDIT_STORE", "DATABASE_URL"] as const) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

/** Analyzes a project as `owner` and returns the parsed response body. */
async function analyzeAs(
  owner: { id: string; email: string; role: Role },
  projectId: string,
  projectName: string,
): Promise<{ projectId: string; components: Array<{ id: string; riskLevel: string }> }> {
  signIn(owner);
  const res = await analyzeRoute(
    jsonRequest("http://localhost/api/projects/analyze", { prompt: PROMPT, projectId, projectName }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { projectId: string; components: Array<{ id: string; riskLevel: string }> };
}

describe("GET /api/projects (owner-scoped listing)", () => {
  it("lists only the current user's projects, with summary fields", async () => {
    const a = await analyzeAs(USER_A, "proj-list-a", "Alpha Project");
    await analyzeAs(USER_B, "proj-list-b", "Beta Project");

    signIn(USER_A);
    const res = await projectsListRoute(getRequest("http://localhost/api/projects"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      projects: Array<{
        id: string;
        name: string;
        taskCount: number;
        highestRiskLevel: string | null;
        lastAnalyzedAt: string;
        status: string;
        tasks: Array<{ approvedByHuman: boolean }>;
      }>;
    };
    expect(body.projects.map((p) => p.id)).toEqual(["proj-list-a"]);
    const [alpha] = body.projects;
    expect(alpha.name).toBe("Alpha Project");
    expect(alpha.taskCount).toBe(a.components.length);
    expect(alpha.highestRiskLevel).toBe("HIGH");
    expect(alpha.lastAnalyzedAt).toBeTruthy();
    expect(alpha.status).toBe("BLOCKED_APPROVAL");
    expect(alpha.tasks.every((task) => task.approvedByHuman === false)).toBe(true);

    signIn(USER_B);
    const resB = await projectsListRoute(getRequest("http://localhost/api/projects"));
    const bodyB = (await resB.json()) as { projects: Array<{ id: string }> };
    expect(bodyB.projects.map((p) => p.id)).toEqual(["proj-list-b"]);
  });

  it("requires a session", async () => {
    signOut();
    const res = await projectsListRoute(getRequest("http://localhost/api/projects"));
    expect(res.status).toBe(401);
  });
});

describe("GET /api/projects/[id] (detail scoping)", () => {
  it("owner and security reviewer can read, another developer cannot (404)", async () => {
    await analyzeAs(USER_A, "proj-detail-a", "Detail Project");

    signIn(USER_A);
    const own = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-detail-a"),
      taskParams("proj-detail-a"),
    );
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as { project: { id: string; tasks: unknown[] } };
    expect(ownBody.project.id).toBe("proj-detail-a");
    expect(ownBody.project.tasks.length).toBeGreaterThan(0);

    signIn(REVIEWER);
    const reviewerView = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-detail-a"),
      taskParams("proj-detail-a"),
    );
    expect(reviewerView.status).toBe(200);

    signIn(USER_B);
    const other = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-detail-a"),
      taskParams("proj-detail-a"),
    );
    expect(other.status).toBe(404);
    expect(((await other.json()) as { code: string }).code).toBe("PROJECT_NOT_FOUND");
  });
});

describe("DELETE /api/projects/[id]", () => {
  it("owner can delete; a non-owner developer cannot and the project remains", async () => {
    await analyzeAs(USER_A, "proj-delete-a", "Delete Me");

    signIn(USER_B);
    const forbidden = await projectDeleteRoute(
      getRequest("http://localhost/api/projects/proj-delete-a"),
      taskParams("proj-delete-a"),
    );
    // getRequest builds a GET; the route handler itself does not check the
    // method (Next.js dispatches by exported handler), so this exercises
    // DELETE authorization directly.
    expect(forbidden.status).toBe(404);

    signIn(USER_A);
    const detail = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-delete-a"),
      taskParams("proj-delete-a"),
    );
    expect(detail.status).toBe(200);

    const deleted = await projectDeleteRoute(
      getRequest("http://localhost/api/projects/proj-delete-a"),
      taskParams("proj-delete-a"),
    );
    expect(deleted.status).toBe(200);

    const after = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-delete-a"),
      taskParams("proj-delete-a"),
    );
    expect(after.status).toBe(404);
    const list = await projectsListRoute(getRequest("http://localhost/api/projects"));
    const listBody = (await list.json()) as { projects: Array<{ id: string }> };
    expect(listBody.projects.map((p) => p.id)).not.toContain("proj-delete-a");
  });
});

describe("handoff from an analyzed project (LOW/MEDIUM immediate, HIGH after approval)", () => {
  it("gates HIGH until approval, then unlocks with the audit id", async () => {
    const analyzed = await analyzeAs(USER_A, "proj-handoff-a", "Handoff Project");
    const high = analyzed.components.find((c) => c.riskLevel === "HIGH");
    const nonHigh = analyzed.components.find((c) => c.riskLevel !== "HIGH");
    expect(high).toBeDefined();
    expect(nonHigh).toBeDefined();

    signIn(USER_A);
    const immediate = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${nonHigh!.id}/handoff`),
      taskParams(nonHigh!.id),
    );
    expect(immediate.status).toBe(200);

    const locked = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${high!.id}/handoff`),
      taskParams(high!.id),
    );
    expect(locked.status).toBe(409);

    // Approve through the real gate as a reviewer.
    const runtime = await getGovernanceRuntime();
    const task = await runtime.tasks.findTask(high!.id);
    signIn(REVIEWER);
    const approve = await approveRoute(
      jsonRequest(`http://localhost/api/tasks/${high!.id}/approve`, {
        rationale: "Controls reviewed for the analyzed project task.",
        selectedMitigations: task!.recommendedMitigations,
      }),
      taskParams(high!.id),
    );
    expect(approve.status).toBe(200);
    const approveBody = (await approve.json()) as { entry: { id: string; projectId: string; actorUserId?: string } };
    expect(approveBody.entry.projectId).toBe("proj-handoff-a");
    expect(approveBody.entry.actorUserId).toBe(REVIEWER.id);

    signIn(USER_A);
    const unlocked = await handoffRoute(
      getRequest(`http://localhost/api/tasks/${high!.id}/handoff`),
      taskParams(high!.id),
    );
    expect(unlocked.status).toBe(200);
    const unlockedBody = (await unlocked.json()) as { prompt: string };
    expect(unlockedBody.prompt).toContain(`Audit ID: \`${approveBody.entry.id}\``);

    // Detail overlay now reports the task as approved.
    const detail = await projectDetailRoute(
      getRequest("http://localhost/api/projects/proj-handoff-a"),
      taskParams("proj-handoff-a"),
    );
    const detailBody = (await detail.json()) as {
      project: { tasks: Array<{ id: string; approvedByHuman: boolean }> };
    };
    expect(detailBody.project.tasks.find((t) => t.id === high!.id)?.approvedByHuman).toBe(true);
  });
});

describe("GET /api/projects/[id]/audit (export scoped to owner/project)", () => {
  it("owner developer can export own project; non-owner developer cannot; reviewer can", async () => {
    const analyzed = await analyzeAs(USER_A, "proj-audit-a", "Audit Project");
    await analyzeAs(USER_B, "proj-audit-b", "Other Project");
    const high = analyzed.components.find((c) => c.riskLevel === "HIGH")!;
    const runtime = await getGovernanceRuntime();
    const task = await runtime.tasks.findTask(high.id);

    signIn(REVIEWER);
    const approve = await approveRoute(
      jsonRequest(`http://localhost/api/tasks/${high.id}/approve`, {
        rationale: "Audit export scoping test decision.",
        selectedMitigations: task!.recommendedMitigations,
      }),
      taskParams(high.id),
    );
    expect(approve.status).toBe(200);

    // Owner (developer) may export their own project's audit trail.
    signIn(USER_A);
    const ownExport = await auditRoute(
      getRequest("http://localhost/api/projects/proj-audit-a/audit"),
      taskParams("proj-audit-a"),
    );
    expect(ownExport.status).toBe(200);
    const ownBody = (await ownExport.json()) as {
      projectId: string;
      chain: { verified: boolean };
      entries: Array<{ projectId: string | null; taskId: string }>;
    };
    expect(ownBody.chain.verified).toBe(true);
    expect(ownBody.entries).toHaveLength(1);
    expect(ownBody.entries[0].projectId).toBe("proj-audit-a");

    // Non-owner developer is denied even though the project exists.
    signIn(USER_B);
    const otherExport = await auditRoute(
      getRequest("http://localhost/api/projects/proj-audit-a/audit"),
      taskParams("proj-audit-a"),
    );
    expect(otherExport.status).toBe(403);

    // Entries never leak across projects: B's project export is empty.
    const bExport = await auditRoute(
      getRequest("http://localhost/api/projects/proj-audit-b/audit"),
      taskParams("proj-audit-b"),
    );
    expect(bExport.status).toBe(200);
    const bBody = (await bExport.json()) as { entries: unknown[] };
    expect(bBody.entries).toEqual([]);

    // A security reviewer (non-owner) retains the export role.
    signIn(REVIEWER);
    const reviewerExport = await auditRoute(
      getRequest("http://localhost/api/projects/proj-audit-a/audit?format=csv"),
      taskParams("proj-audit-a"),
    );
    expect(reviewerExport.status).toBe(200);
    const csv = await reviewerExport.text();
    expect(csv).toContain("actorUserId");
    expect(csv).toContain("proj-audit-a");
    expect(csv).not.toContain("proj-audit-b");
  });
});
