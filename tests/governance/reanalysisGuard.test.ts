// Phase P1 — no re-analysis.
//
// `POST /api/projects/analyze` must analyze a project at most once:
//   * a second request for an ANALYZED project returns 409 ALREADY_ANALYZED
//     (and reports the original `analyzedAt` — the stored result is reused);
//   * `force: true` is honoured for an admin only (a developer still gets 409);
//   * the guard runs before the pipeline, for the SSE path as well, so a
//     refresh/revisit (which re-issues a request) cannot silently re-analyze;
//   * another user's project is not even acknowledged (404).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSessionActor } from "@lib/auth/session";
import { POST as analyzeRoute } from "@/app/api/projects/analyze/route";
import type { Role } from "@lib/auth/rbac";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/taskRegistry";
import { clearLocalProjectsForTests, type GovernanceProjectRepository } from "@lib/governance/projects";
import {
  resetGovernanceRuntime,
  resolveProjectRepository,
  setGovernanceRuntime,
  type GovernanceRuntime,
} from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { createTestRuntime, jsonRequest } from "./helpers";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const URL = "http://localhost/api/projects/analyze";
const PROMPT =
  "Build a project management application with user authentication, team management, task management, and payment integration.";

const DEVELOPER = { id: "user-p1-dev", email: "p1-dev@example.com", role: "developer" as Role };
const ADMIN = { id: "user-p1-admin", email: "p1-admin@example.com", role: "admin" as Role };
const OTHER = { id: "user-p1-other", email: "p1-other@example.com", role: "developer" as Role };

function signIn(actor: { id: string; email: string; role: Role } | null): void {
  vi.mocked(readSessionActor).mockResolvedValue(actor);
}

function analyze(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return analyzeRoute(jsonRequest(URL, { prompt: PROMPT, ...body }, headers));
}

let runtime: GovernanceRuntime;
let repository: GovernanceProjectRepository;

beforeEach(async () => {
  await resetRateLimitsForTests();
  clearLocalProjectsForTests();
  clearAnalyzedGovernanceTasks(true);
  runtime = createTestRuntime();
  setGovernanceRuntime(runtime);
  repository = resolveProjectRepository(runtime);
});

afterEach(async () => {
  setGovernanceRuntime(null);
  await resetGovernanceRuntime();
  clearAnalyzedGovernanceTasks(false);
  clearLocalProjectsForTests();
  signIn(null);
  vi.unstubAllEnvs();
});

describe("POST /api/projects/analyze — a project is analyzed once", () => {
  it("analyzes on the first explicit request and stamps analyzedAt + ANALYZED", async () => {
    signIn(DEVELOPER);

    const response = await analyze({ projectId: "proj-p1-once", projectName: "Once" });
    expect(response.status).toBe(200);

    const project = await repository.getById("proj-p1-once");
    expect(project).not.toBeNull();
    expect(project!.analysisStatus).toBe("ANALYZED");
    expect(project!.analyzedAt).toBeTruthy();
    expect(project!.taskCount).toBeGreaterThan(0);
  });

  it("refuses a second analyze with 409 ALREADY_ANALYZED and the original analyzedAt", async () => {
    signIn(DEVELOPER);

    const first = await analyze({ projectId: "proj-p1-second", projectName: "Second" });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { projectId: string };
    expect(firstBody.projectId).toBe("proj-p1-second");

    const second = await analyze({ projectId: "proj-p1-second", projectName: "Second" });
    expect(second.status).toBe(409);
    const body = (await second.json()) as {
      code: string;
      projectId: string;
      analysisStatus: string;
      analyzedAt: string;
      components?: unknown;
    };
    expect(body.code).toBe("ALREADY_ANALYZED");
    expect(body.projectId).toBe("proj-p1-second");
    expect(body.analysisStatus).toBe("ANALYZED");
    expect(new Date(body.analyzedAt).getTime()).toBeGreaterThan(0);
    // Nothing was re-analyzed: no component payload comes back.
    expect(body.components).toBeUndefined();
  });

  it("refuses the SSE path too (409 JSON before any stream starts)", async () => {
    signIn(DEVELOPER);
    expect((await analyze({ projectId: "proj-p1-sse" })).status).toBe(200);

    const second = await analyze({ projectId: "proj-p1-sse", stream: true }, { Accept: "text/event-stream" });
    expect(second.status).toBe(409);
    expect(second.headers.get("content-type")).toContain("application/json");
    expect(((await second.json()) as { code: string }).code).toBe("ALREADY_ANALYZED");
  });

  it("ignores force=true from a developer (409, flagged ADMIN_ONLY)", async () => {
    signIn(DEVELOPER);
    expect((await analyze({ projectId: "proj-p1-force-dev" })).status).toBe(200);

    const forced = await analyze({ projectId: "proj-p1-force-dev", force: true });
    expect(forced.status).toBe(409);
    const body = (await forced.json()) as { code: string; forceRefused?: string };
    expect(body.code).toBe("ALREADY_ANALYZED");
    expect(body.forceRefused).toBe("ADMIN_ONLY");
  });

  it("allows an admin to force a re-analysis (explicit, admin-only)", async () => {
    signIn(DEVELOPER);
    expect((await analyze({ projectId: "proj-p1-force-admin" })).status).toBe(200);

    signIn(ADMIN);
    const forced = await analyze({ projectId: "proj-p1-force-admin", force: true });
    expect(forced.status).toBe(200);
    const forcedBody = (await forced.json()) as { components: unknown[]; persisted: string };
    expect(forcedBody.components.length).toBeGreaterThan(0);
    expect(forcedBody.persisted).toBe("local-registry");
    const after = await repository.getById("proj-p1-force-admin");
    expect(after?.analysisStatus).toBe("ANALYZED");
    expect(after?.analyzedAt).toBeTruthy();
  });

  it("does not acknowledge another user's project (404)", async () => {
    signIn(DEVELOPER);
    expect((await analyze({ projectId: "proj-p1-owned" })).status).toBe(200);

    signIn(OTHER);
    const response = await analyze({ projectId: "proj-p1-owned" });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("PROJECT_NOT_FOUND");
  });

  it("still creates a fresh project per request when no projectId is sent", async () => {
    signIn(DEVELOPER);
    const first = (await (await analyze({})).json()) as { projectId: string };
    const second = (await (await analyze({})).json()) as { projectId: string };
    expect(first.projectId).not.toBe(second.projectId);
  });
});
