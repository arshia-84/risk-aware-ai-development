// Phase P2 — security-reviewer request workflow (mock Prisma).
//
// The Prisma repository is exercised against an in-memory fake Prisma client
// (same structural-fake pattern as tests/auth/prismaUserStore.test.ts), and
// the real route handlers run on top of it via an injected governance
// runtime. Covered: username/role validation on create, inbox listing,
// accept/reject addressing + state transitions, requester cancel, the
// per-project rate limit, and the designated-reviewer gate on the real
// approve route (403 for a non-designated security reviewer).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createRequestRoute } from "@/app/api/projects/[id]/reviewer-request/route";
import { GET as listRequestsRoute } from "@/app/api/reviewer-requests/route";
import { POST as acceptRoute } from "@/app/api/reviewer-requests/[id]/accept/route";
import { POST as rejectRoute } from "@/app/api/reviewer-requests/[id]/reject/route";
import { POST as cancelRoute } from "@/app/api/reviewer-requests/[id]/cancel/route";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { InMemoryAuditLedgerStore } from "@lib/audit/store";
import { readSessionActor } from "@lib/auth/session";
import type { Role } from "@lib/auth/rbac";
import { approveTask } from "@lib/governance/approvalService";
import {
  createPrismaReviewerRequestRepository,
  type ReviewerPrismaLikeClient,
} from "@lib/governance/reviewerRequests";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { createTestRuntime, getRequest, jsonRequest, storedTask, stubSideEffects, taskParams } from "./helpers";
import type { GovernanceTaskRepository } from "@lib/governance/tasks";
import type { Actor } from "@lib/auth/actor";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

// ---------------------------------------------------------------------------
// Fake Prisma client (in-memory delegates used by the repository)
// ---------------------------------------------------------------------------

interface FakeUserRow {
  id: string;
  email: string;
  username: string;
  name: string;
  role: string;
}

const USERS: FakeUserRow[] = [
  { id: "user-dev-1", email: "dev1@example.com", username: "dev1", name: "Dev One", role: "developer" },
  { id: "user-dev-2", email: "dev2@example.com", username: "dev2", name: "Dev Two", role: "developer" },
  { id: "user-rev-1", email: "rev1@example.com", username: "rev1", name: "Reviewer One", role: "security_reviewer" },
  { id: "user-rev-2", email: "rev2@example.com", username: "rev2", name: "Reviewer Two", role: "security_reviewer" },
  { id: "user-admin-1", email: "boss@example.com", username: "boss", name: "Boss", role: "admin" },
];

interface FakeProjectRow {
  id: string;
  name: string;
  ownerId: string;
}

const PROJECTS: FakeProjectRow[] = [
  { id: "proj-1", name: "Payments App", ownerId: "user-dev-1" },
  { id: "proj-2", name: "Mobile App", ownerId: "user-dev-1" },
  { id: "proj-3", name: "Docs Portal", ownerId: "user-dev-1" },
  { id: "proj-other", name: "Someone Elses", ownerId: "user-dev-2" },
  { id: "proj-rev", name: "Reviewerative", ownerId: "user-rev-1" },
];

type Row = Record<string, unknown>;

function matchesWhere(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (value && typeof value === "object" && "in" in (value as Row)) {
      const list = (value as { in: unknown[] }).in;
      if (!list.includes(row[key])) return false;
    } else if (value === null) {
      if (row[key] !== null && row[key] !== undefined) return false;
    } else if (row[key] !== value) {
      return false;
    }
  }
  return true;
}

function userById(id: unknown): FakeUserRow | null {
  return USERS.find((u) => u.id === id) ?? null;
}

function enrichRequest(row: Row): Row {
  const project = PROJECTS.find((p) => p.id === row.projectId) ?? null;
  const requester = userById(row.requesterId);
  const reviewer = userById(row.reviewerId);
  return {
    ...row,
    project: project ? { name: project.name } : null,
    requester: requester ? { id: requester.id, email: requester.email, username: requester.username } : null,
    reviewer: reviewer ? { id: reviewer.id, email: reviewer.email, username: reviewer.username } : null,
  };
}

function createFakePrismaClient() {
  const requests = new Map<string, Row>();
  const notifications = new Map<string, Row>();
  let sequence = 0;

  const client = {
    user: {
      async findUnique(args: Row) {
        const where = args.where as Row;
        const found =
          USERS.find((u) => (where.username ? u.username === where.username : u.email === where.email)) ?? null;
        return found ? { ...found } : null;
      },
    },
    project: {
      async findUnique(args: Row) {
        const where = args.where as Row;
        const found = PROJECTS.find((p) => p.id === where.id) ?? null;
        if (!found) return null;
        const owner = userById(found.ownerId);
        return { ...found, owner: owner ? { id: owner.id, email: owner.email } : null };
      },
    },
    reviewRequest: {
      async create(args: Row) {
        sequence += 1;
        const data = { ...(args.data as Row) };
        const row: Row = {
          id: `rr-fake-${sequence}`,
          message: null,
          status: "PENDING",
          reviewerId: null,
          respondedAt: null,
          createdAt: new Date(Date.UTC(2026, 11, 27, 12, 0, sequence)),
          ...data,
        };
        requests.set(row.id as string, row);
        return enrichRequest(row);
      },
      async findUnique(args: Row) {
        const where = args.where as Row;
        const row = requests.get(String(where.id)) ?? null;
        return row ? enrichRequest(row) : null;
      },
      async findMany(args: Row = {}) {
        const where = args.where as Record<string, unknown> | undefined;
        return [...requests.values()].filter((r) => matchesWhere(r, where)).map(enrichRequest);
      },
      async update(args: Row) {
        const where = args.where as Row;
        const data = args.data as Row;
        const id = String(where.id);
        const existing = requests.get(id);
        if (!existing) throw new Error("Record to update not found.");
        const updated = { ...existing, ...data };
        requests.set(id, updated);
        return enrichRequest(updated);
      },
    },
    notification: {
      async create(args: Row) {
        sequence += 1;
        const row: Row = {
          id: `ntf-fake-${sequence}`,
          readAt: null,
          createdAt: new Date(),
          ...(args.data as Row),
        };
        notifications.set(row.id as string, row);
        return { ...row };
      },
      async count(args: Row = {}) {
        const where = args.where as Record<string, unknown> | undefined;
        return [...notifications.values()].filter((n) => matchesWhere(n, where)).length;
      },
      async updateMany(args: Row) {
        const where = args.where as Record<string, unknown> | undefined;
        const data = args.data as Row;
        let count = 0;
        for (const [id, row] of notifications) {
          if (matchesWhere(row, where)) {
            notifications.set(id, { ...row, ...data });
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  return { client: client as unknown as ReviewerPrismaLikeClient, requests, notifications };
}

// ---------------------------------------------------------------------------
// Session + request helpers
// ---------------------------------------------------------------------------

function signIn(user: FakeUserRow): void {
  vi.mocked(readSessionActor).mockResolvedValue({
    id: user.id,
    email: user.email,
    role: user.role as Role,
    username: user.username,
  });
}

const DEV1 = USERS[0];
const DEV2 = USERS[1];
const REV1 = USERS[2];
const REV2 = USERS[3];
const ADMIN = USERS[4];

let runtime: GovernanceRuntime;
let fake: ReturnType<typeof createFakePrismaClient>;

async function seedAcceptedForDemoProject(): Promise<void> {
  const repo = createPrismaReviewerRequestRepository(fake.client);
  await repo.createRequest({
    projectId: "demo-project",
    requesterId: DEV1.id,
    reviewerUsername: "rev1",
    status: "ACCEPTED",
    reviewerId: REV1.id,
    respondedAt: new Date().toISOString(),
  });
}

beforeEach(async () => {
  await resetRateLimitsForTests();
  fake = createFakePrismaClient();
  runtime = createTestRuntime({ reviewerRequests: createPrismaReviewerRequestRepository(fake.client) });
  setGovernanceRuntime(runtime);
  vi.mocked(readSessionActor).mockResolvedValue(null);
});

afterEach(async () => {
  await resetGovernanceRuntime();
  await resetRateLimitsForTests();
});

function createRequest(projectId: string, body: unknown) {
  return createRequestRoute(jsonRequest(`http://localhost/api/projects/${projectId}/reviewer-request`, body), taskParams(projectId));
}

describe("POST /api/projects/[id]/reviewer-request", () => {
  it("creates a PENDING request for a valid security reviewer (201)", async () => {
    signIn(DEV1);
    const response = await createRequest("proj-1", { reviewerUsername: "rev1", message: "Please review the billing task." });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.ok).toBe(true);
    expect(json.request.status).toBe("PENDING");
    expect(json.request.reviewerId).toBeNull();
    expect(json.request.reviewerUsername).toBe("rev1");
    expect(json.request.projectName).toBe("Payments App");
    expect(json.request.message).toContain("billing");
  });

  it("rejects a non-existent username with 403 and a clear message", async () => {
    signIn(DEV1);
    const response = await createRequest("proj-1", { reviewerUsername: "ghost" });
    expect(response.status).toBe(403);
    const json = await response.json();
    expect(json.code).toBe("REVIEWER_NOT_FOUND");
    expect(json.error).toContain("@ghost");
    expect(fake.requests.size).toBe(0);
  });

  it("accepts a developer username (Phase P4) and reports the opt-in state", async () => {
    signIn(DEV1);
    const response = await createRequest("proj-1", { reviewerUsername: "dev2" });
    // Phase P4: ANY existing user may be asked; a developer must opt in before
    // they can accept, which the response tells the requester.
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.request.status).toBe("PENDING");
    expect(json.request.reviewerUsername).toBe("dev2");
    expect(json.reviewerRole).toBe("developer");
    expect(json.reviewerAvailableAsReviewer).toBe(false);
    expect(fake.requests.size).toBe(1);
  });

  it("requires authentication (401)", async () => {
    const response = await createRequest("proj-1", { reviewerUsername: "rev1" });
    expect(response.status).toBe(401);
  });

  it("returns 404 for another user's project", async () => {
    signIn(DEV1);
    const response = await createRequest("proj-other", { reviewerUsername: "rev1" });
    expect(response.status).toBe(404);
    expect(fake.requests.size).toBe(0);
  });

  it("rejects a message over 1000 characters with 400", async () => {
    signIn(DEV1);
    const response = await createRequest("proj-1", { reviewerUsername: "rev1", message: "x".repeat(1_001) });
    expect(response.status).toBe(400);
    expect(fake.requests.size).toBe(0);
  });

  it("blocks a second pending request for the same project (409)", async () => {
    signIn(DEV1);
    expect((await createRequest("proj-1", { reviewerUsername: "rev1" })).status).toBe(201);
    const second = await createRequest("proj-1", { reviewerUsername: "rev2" });
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe("REVIEW_REQUEST_PENDING");
  });

  it("self-designation by a security reviewer starts ACCEPTED", async () => {
    signIn(REV1);
    const response = await createRequest("proj-rev", { reviewerUsername: "Rev1" });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.selfDesignated).toBe(true);
    expect(json.request.status).toBe("ACCEPTED");
    expect(json.request.reviewerId).toBe(REV1.id);
  });

  it("self-designation by a developer starts ACCEPTED (the owner's decision)", async () => {
    // A developer who owns a project may name themselves as the designated
    // approver ("I will handle approvals myself"). The choice is the consent,
    // so it skips the request/accept round-trip and starts ACCEPTED — the same
    // as a security reviewer. The HIGH-risk approval gate then allows them as
    // the project's designated reviewer (see approvalService.recordDecision).
    signIn(DEV1);
    const response = await createRequest("proj-1", { reviewerUsername: "dev1" });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.selfDesignated).toBe(true);
    expect(json.request.status).toBe("ACCEPTED");
    expect(json.request.reviewerId).toBe(DEV1.id);
    expect(json.reviewerRole).toBe("developer");
  });

  it("rate limits repeated requests per project (5/min → 429)", async () => {
    signIn(DEV1);
    let lastStatus = 0;
    for (let i = 0; i < 6; i += 1) {
      const response = await createRequest("proj-1", { reviewerUsername: "rev1" });
      lastStatus = response.status;
      if (i === 5) {
        expect((await response.json()).code).toBe("RATE_LIMITED");
      }
    }
    expect(lastStatus).toBe(429);
  });
});

describe("inbox listing + accept/reject", () => {
  it("the addressed reviewer sees the request in GET /api/reviewer-requests?status=pending", async () => {
    signIn(DEV1);
    await createRequest("proj-1", { reviewerUsername: "rev1", message: "High-risk billing task inside." });

    signIn(REV1);
    const inbox = await listRequestsRoute(getRequest("http://localhost/api/reviewer-requests?status=pending"));
    expect(inbox.status).toBe(200);
    const json = await inbox.json();
    expect(json.requests).toHaveLength(1);
    expect(json.requests[0].projectName).toBe("Payments App");
    expect(json.requests[0].message).toContain("billing");
    expect(json.requests[0].requesterUsername).toBe("dev1");
    expect(json.pendingCount).toBe(1);
    expect(json.badgeCount).toBeGreaterThanOrEqual(1);

    // A different reviewer sees an empty inbox.
    signIn(REV2);
    const other = await listRequestsRoute(getRequest("http://localhost/api/reviewer-requests?status=pending"));
    const otherJson = await other.json();
    expect(otherJson.requests).toHaveLength(0);
    expect(otherJson.pendingCount).toBe(0);
  });

  it("accept works only for the addressed reviewer and stamps reviewerId", async () => {
    signIn(DEV1);
    const created = await (await createRequest("proj-1", { reviewerUsername: "rev1" })).json();
    const id = created.request.id as string;

    signIn(REV2);
    const forbidden = await acceptRoute(new Request(`http://localhost/api/reviewer-requests/${id}/accept`, { method: "POST" }), taskParams(id));
    expect(forbidden.status).toBe(403);

    signIn(REV1);
    const accepted = await acceptRoute(new Request(`http://localhost/api/reviewer-requests/${id}/accept`, { method: "POST" }), taskParams(id));
    expect(accepted.status).toBe(200);
    const json = await accepted.json();
    expect(json.request.status).toBe("ACCEPTED");
    expect(json.request.reviewerId).toBe(REV1.id);
    expect(json.request.respondedAt).toBeTruthy();

    // Responding twice is a conflict.
    const again = await acceptRoute(new Request(`http://localhost/api/reviewer-requests/${id}/accept`, { method: "POST" }), taskParams(id));
    expect(again.status).toBe(409);
  });

  it("reject works for the addressed reviewer and the requester sees it", async () => {
    signIn(DEV1);
    const created = await (await createRequest("proj-2", { reviewerUsername: "rev1", message: "Too busy?" })).json();
    const id = created.request.id as string;

    signIn(REV1);
    const rejected = await rejectRoute(new Request(`http://localhost/api/reviewer-requests/${id}/reject`, { method: "POST" }), taskParams(id));
    expect(rejected.status).toBe(200);
    expect((await rejected.json()).request.status).toBe("REJECTED");

    signIn(DEV1);
    const sent = await listRequestsRoute(getRequest("http://localhost/api/reviewer-requests?box=sent&status=all"));
    const sentJson = await sent.json();
    expect(sentJson.requests).toHaveLength(1);
    expect(sentJson.requests[0].status).toBe("REJECTED");
    expect(sentJson.requests[0].reviewerUsername).toBe("rev1");
  });

  it("requester can cancel a pending request; others cannot", async () => {
    signIn(DEV1);
    const created = await (await createRequest("proj-3", { reviewerUsername: "rev1" })).json();
    const id = created.request.id as string;

    signIn(DEV2);
    const forbidden = await cancelRoute(new Request(`http://localhost/api/reviewer-requests/${id}/cancel`, { method: "POST" }), taskParams(id));
    expect(forbidden.status).toBe(403);

    signIn(DEV1);
    const cancelled = await cancelRoute(new Request(`http://localhost/api/reviewer-requests/${id}/cancel`, { method: "POST" }), taskParams(id));
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json()).request.status).toBe("CANCELLED");

    const again = await cancelRoute(new Request(`http://localhost/api/reviewer-requests/${id}/cancel`, { method: "POST" }), taskParams(id));
    expect(again.status).toBe(409);
  });
});

describe("designated-reviewer gate on task approval", () => {
  const MITIGATIONS: Record<string, string> = {
    authentication: "Argon2id/bcrypt hashing & short-lived access tokens",
    "authorization-system": "Default-deny policy evaluation on every route",
  };

  function approve(taskId: string) {
    return approveRoute(
      jsonRequest(`http://localhost/api/tasks/${taskId}/approve`, {
        rationale: "HMAC and session controls reviewed thoroughly.",
        selectedMitigations: [MITIGATIONS[taskId] ?? MITIGATIONS.authentication],
      }),
      taskParams(taskId),
    );
  }

  it("403s a non-designated security reviewer when an accepted request names someone else", async () => {
    await seedAcceptedForDemoProject();

    signIn(REV2);
    const blocked = await approve("authentication");
    expect(blocked.status).toBe(403);
    const blockedJson = await blocked.json();
    expect(blockedJson.code).toBe("NOT_DESIGNATED_REVIEWER");
    expect(blockedJson.error).toContain("@rev1");
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("allows the designated reviewer and any admin", async () => {
    await seedAcceptedForDemoProject();

    signIn(REV1);
    const byDesignated = await approve("authentication");
    expect(byDesignated.status).toBe(200);

    signIn(ADMIN);
    const byAdmin = await approve("authorization-system");
    expect(byAdmin.status).toBe(200);
  });

  it("without an accepted request, any security reviewer may still decide (existing RBAC)", async () => {
    signIn(REV2);
    const response = await approve("authentication");
    expect(response.status).toBe(200);
  });
});

describe("approval service designated gate (unit)", () => {
  function stubTasks(riskLevel: "HIGH" | "MEDIUM"): GovernanceTaskRepository {
    return {
      kind: "local-registry",
      async findTask() {
        return storedTask({ id: "task-gated", projectId: "proj-x", riskLevel, recommendedMitigations: ["M1"] });
      },
      async resolveActor(actor: Actor) {
        return { id: actor.id, email: actor.email, role: actor.role, username: actor.username ?? null };
      },
      async setTaskStatus() {
        return true;
      },
    };
  }

  const otherReviewer: Actor = {
    id: REV2.id,
    email: REV2.email,
    role: "security_reviewer",
    username: "rev2",
    source: "session",
  };

  it("blocks HIGH decisions by a non-designated reviewer but not MEDIUM ones", async () => {
    const designated = { reviewerId: REV1.id, reviewerUsername: "rev1", reviewerEmail: REV1.email };
    const ledger = new InMemoryAuditLedgerStore();

    const high = await approveTask(
      { taskId: "task-gated", actor: otherReviewer, rationale: "Reviewed it.", selectedMitigations: ["M1"] },
      { tasks: stubTasks("HIGH"), ledger, sideEffects: stubSideEffects(), findDesignatedReviewer: async () => designated },
    );
    expect(high.ok).toBe(false);
    if (!high.ok) {
      expect(high.status).toBe(403);
      expect(high.code).toBe("NOT_DESIGNATED_REVIEWER");
    }

    const medium = await approveTask(
      { taskId: "task-gated", actor: otherReviewer, rationale: "Reviewed it.", selectedMitigations: ["M1"] },
      { tasks: stubTasks("MEDIUM"), ledger, sideEffects: stubSideEffects(), findDesignatedReviewer: async () => designated },
    );
    expect(medium.ok).toBe(true);
  });
});
