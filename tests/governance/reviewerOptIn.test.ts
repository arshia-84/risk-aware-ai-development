// Phase P4 — developer opt-in as security reviewer (routes + service).
//
// A developer may act as a project's security reviewer once they explicitly
// opt in. Covered here:
//   * accept requires the opt-in checkbox for a developer
//     (403 REVIEWER_OPT_IN_REQUIRED) and succeeds with it;
//   * only the addressed user may accept;
//   * the accepted developer becomes the designated approver for HIGH-risk
//     tasks, while a non-designated security reviewer keeps
//     403 NOT_DESIGNATED_REVIEWER and an admin still bypasses;
//   * the opt-in is persisted through the injected availability writer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as acceptRoute } from "@/app/api/reviewer-requests/[id]/accept/route";
import { POST as rejectRoute } from "@/app/api/reviewer-requests/[id]/reject/route";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { readSessionActor } from "@lib/auth/session";
import type { Role } from "@lib/auth/rbac";
import {
  respondToReviewRequest,
  type CreateReviewRequestData,
  type ListReviewRequestsFilter,
  type NotificationRecord,
  type ReviewRequestRecord,
  type ReviewerRequestRepository,
  type ReviewerUserRef,
} from "@lib/governance/reviewerRequests";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { createTestRuntime, jsonRequest, taskParams } from "./helpers";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const USERS: ReviewerUserRef[] = [
  { id: "user-dev-1", email: "dev1@example.com", username: "dev1", role: "developer", availableAsReviewer: false },
  { id: "user-dev-2", email: "dev2@example.com", username: "dev2", role: "developer", availableAsReviewer: false },
  { id: "user-rev-2", email: "rev2@example.com", username: "rev2", role: "security_reviewer" },
  { id: "user-admin-1", email: "boss@example.com", username: "boss", role: "admin" },
];

const DEV1 = USERS[0];
const DEV2 = USERS[1];
const REV2 = USERS[2];
const ADMIN = USERS[3];

/** Minimal in-memory reviewer-request repository (no database, no fake Prisma). */
function createMemoryReviewerRepository(): ReviewerRequestRepository & { requests: Map<string, ReviewRequestRecord> } {
  const requests = new Map<string, ReviewRequestRecord>();
  const notifications = new Map<string, NotificationRecord>();
  let sequence = 0;

  function record(data: CreateReviewRequestData): ReviewRequestRecord {
    sequence += 1;
    const row: ReviewRequestRecord = {
      id: `rr-mem-${sequence}`,
      projectId: data.projectId,
      projectName: data.projectId === "demo-project" ? "Demo Payments" : null,
      requesterId: data.requesterId,
      requesterUsername: data.requesterUsername ?? null,
      requesterEmail: data.requesterEmail ?? null,
      reviewerId: data.reviewerId ?? null,
      reviewerUsername: data.reviewerUsername,
      reviewerEmail: null,
      reviewerRole: data.reviewerRole ?? null,
      message: data.message ?? null,
      status: data.status ?? "PENDING",
      createdAt: new Date(Date.UTC(2026, 11, 27, 12, 0, sequence)).toISOString(),
      respondedAt: data.respondedAt ?? null,
    };
    requests.set(row.id, row);
    return { ...row };
  }

  return {
    kind: "local",
    requests,
    async findUserByUsername(username) {
      return USERS.find((user) => user.username === username.trim().toLowerCase()) ?? null;
    },
    async findUserByEmail(email) {
      return USERS.find((user) => user.email === email.trim().toLowerCase()) ?? null;
    },
    async findProject(projectId) {
      return { id: projectId, name: "Demo Payments", ownerId: DEV1.id };
    },
    async createRequest(data) {
      return record(data);
    },
    async findRequestById(id) {
      return requests.get(id) ?? null;
    },
    async listRequests(filter: ListReviewRequestsFilter) {
      return [...requests.values()]
        .filter((row) => (filter.projectId ? row.projectId === filter.projectId : true))
        .filter((row) => (filter.requesterId ? row.requesterId === filter.requesterId : true))
        .filter((row) => (filter.reviewerId ? row.reviewerId === filter.reviewerId : true))
        .filter((row) =>
          filter.reviewerUsername ? row.reviewerUsername === filter.reviewerUsername.toLowerCase() : true,
        )
        .filter((row) => (filter.status ? row.status === filter.status : true))
        .filter((row) => (filter.statuses?.length ? filter.statuses.includes(row.status) : true))
        .map((row) => ({ ...row }));
    },
    async updateRequest(id, patch) {
      const existing = requests.get(id);
      if (!existing) return null;
      const updated: ReviewRequestRecord = {
        ...existing,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.reviewerId !== undefined ? { reviewerId: patch.reviewerId } : {}),
        ...(patch.respondedAt !== undefined ? { respondedAt: patch.respondedAt } : {}),
      };
      requests.set(id, updated);
      return { ...updated };
    },
    async createNotification(data) {
      sequence += 1;
      const row: NotificationRecord = {
        id: `ntf-mem-${sequence}`,
        userId: data.userId,
        kind: data.kind,
        reviewRequestId: data.reviewRequestId ?? null,
        title: data.title,
        body: data.body ?? null,
        readAt: null,
        createdAt: new Date().toISOString(),
      };
      notifications.set(row.id, row);
      return row;
    },
    async countUnreadNotifications(userId) {
      return [...notifications.values()].filter((row) => row.userId === userId && !row.readAt).length;
    },
    async markNotificationsRead(userId) {
      let updated = 0;
      for (const [id, row] of notifications) {
        if (row.userId === userId && !row.readAt) {
          notifications.set(id, { ...row, readAt: new Date().toISOString() });
          updated += 1;
        }
      }
      return updated;
    },
  };
}

let repository: ReturnType<typeof createMemoryReviewerRepository>;
let runtime: GovernanceRuntime;

function signIn(user: ReviewerUserRef, role: Role = user.role): void {
  vi.mocked(readSessionActor).mockResolvedValue({
    id: user.id,
    email: user.email,
    role,
    username: user.username,
  });
}

async function seedPendingRequestFor(dev: ReviewerUserRef): Promise<string> {
  const created = await repository.createRequest({
    projectId: "demo-project",
    requesterId: "user-requester",
    requesterUsername: "requester",
    requesterEmail: "requester@example.com",
    reviewerUsername: dev.username!,
    reviewerRole: dev.role,
  });
  return created.id;
}

function accept(id: string, body: unknown = {}) {
  return acceptRoute(jsonRequest(`http://localhost/api/reviewer-requests/${id}/accept`, body), taskParams(id));
}

function approveHigh(taskId: string) {
  const mitigations: Record<string, string> = {
    authentication: "Argon2id/bcrypt hashing & short-lived access tokens",
    "payment-integration": "Verify raw-body webhook HMAC signatures",
    "authorization-system": "Centralized permission matrix + IDOR test suite",
  };
  return approveRoute(
    jsonRequest(`http://localhost/api/tasks/${taskId}/approve`, {
      rationale: "Reviewed the controls with the platform team.",
      selectedMitigations: [mitigations[taskId]],
    }),
    taskParams(taskId),
  );
}

beforeEach(async () => {
  await resetRateLimitsForTests();
  repository = createMemoryReviewerRepository();
  runtime = createTestRuntime({ reviewerRequests: repository });
  setGovernanceRuntime(runtime);
  vi.mocked(readSessionActor).mockResolvedValue(null);
});

afterEach(async () => {
  await resetGovernanceRuntime();
  await resetRateLimitsForTests();
});

describe("accepting a review request as a developer (Phase P4)", () => {
  it("requires the opt-in checkbox: 403 REVIEWER_OPT_IN_REQUIRED", async () => {
    const id = await seedPendingRequestFor(DEV1);
    signIn(DEV1);

    const blocked = await accept(id);
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).code).toBe("REVIEWER_OPT_IN_REQUIRED");
    expect(repository.requests.get(id)?.status).toBe("PENDING");
  });

  it("accepts with the opt-in ticked and becomes the designated reviewer", async () => {
    const id = await seedPendingRequestFor(DEV1);
    signIn(DEV1);

    const accepted = await accept(id, { availableAsReviewer: true });
    expect(accepted.status).toBe(200);
    const json = await accepted.json();
    expect(json.request.status).toBe("ACCEPTED");
    expect(json.request.reviewerId).toBe(DEV1.id);
    expect(json.reviewerOptedIn).toBe(true);
  });

  it("only the addressed user may accept", async () => {
    const id = await seedPendingRequestFor(DEV1);
    signIn(DEV2);

    const forbidden = await accept(id, { availableAsReviewer: true });
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).code).toBe("FORBIDDEN");
    expect(repository.requests.get(id)?.status).toBe("PENDING");
  });

  it("persists the opt-in through the availability writer (service level)", async () => {
    const setUserAvailableAsReviewer = vi.fn(async () => null);
    const created = await repository.createRequest({
      projectId: "demo-project",
      requesterId: "user-requester",
      reviewerUsername: "dev1",
      reviewerRole: "developer",
    });

    const outcome = await respondToReviewRequest(
      {
        actor: { id: DEV1.id, email: DEV1.email, role: "developer", username: "dev1", source: "session" },
        requestId: created.id,
        decision: "ACCEPTED",
        optIn: true,
      },
      { requests: repository, setUserAvailableAsReviewer },
    );

    expect(outcome.ok).toBe(true);
    expect(setUserAvailableAsReviewer).toHaveBeenCalledWith(DEV1.id, true);
  });

  it("lets a developer reject without opting in", async () => {
    const id = await seedPendingRequestFor(DEV1);
    signIn(DEV1);

    const rejected = await rejectRoute(
      jsonRequest(`http://localhost/api/reviewer-requests/${id}/reject`, {}),
      taskParams(id),
    );
    expect(rejected.status).toBe(200);
    expect((await rejected.json()).request.status).toBe("REJECTED");
  });
});

describe("designated developer reviewer gate on HIGH-risk approvals", () => {
  async function acceptAsDesignatedDeveloper(): Promise<void> {
    const id = await seedPendingRequestFor(DEV1);
    signIn(DEV1);
    expect((await accept(id, { availableAsReviewer: true })).status).toBe(200);
  }

  it("allows the designated developer to approve a HIGH-risk task", async () => {
    await acceptAsDesignatedDeveloper();
    signIn(DEV1);

    const approved = await approveHigh("authentication");
    expect(approved.status).toBe(200);
    const json = await approved.json();
    expect(json.decision).toBe("APPROVED");
    expect(json.task.riskLevel).toBe("HIGH");
  });

  it("keeps 403 NOT_DESIGNATED_REVIEWER for another security reviewer", async () => {
    await acceptAsDesignatedDeveloper();
    signIn(REV2);

    const blocked = await approveHigh("payment-integration");
    expect(blocked.status).toBe(403);
    const json = await blocked.json();
    expect(json.code).toBe("NOT_DESIGNATED_REVIEWER");
    expect(json.error).toContain("@dev1");
  });

  it("still lets an admin bypass the designation", async () => {
    await acceptAsDesignatedDeveloper();
    signIn(ADMIN);

    const approved = await approveHigh("authorization-system");
    expect(approved.status).toBe(200);
  });

  it("keeps the plain role gate for a developer who is not designated", async () => {
    signIn(DEV2);
    const blocked = await approveHigh("authentication");
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).code).toBe("FORBIDDEN");
  });
});
