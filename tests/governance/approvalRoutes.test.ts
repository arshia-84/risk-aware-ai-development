import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { POST as rejectRoute } from "@/app/api/tasks/[id]/reject/route";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { createTestRuntime, jsonRequest, stubSideEffects, taskParams } from "./helpers";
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

function approveRequest(id: string, body: unknown, headers: Record<string, string> = sessionHeaders("security_reviewer")) {
  return jsonRequest(`http://localhost/api/tasks/${id}/approve`, body, headers);
}

describe("POST /api/tasks/[id]/approve", () => {
  it("requires an authenticated actor", async () => {
    const response = await approveRoute(
      approveRequest("authentication", { rationale: "Reviewed.", selectedMitigations: ["x"] }, {}),
      taskParams("authentication"),
    );
    expect(response.status).toBe(401);
    const json = await response.json();
    expect(json.code).toBe("UNAUTHENTICATED");
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("ignores forged identity headers when there is no session", async () => {
    const response = await approveRoute(
      approveRequest(
        "authentication",
        { rationale: "Reviewed.", selectedMitigations: ["x"] },
        { ...sessionHeaders(null), "x-actor-email": "admin@example.com", "x-actor-role": "admin" },
      ),
      taskParams("authentication"),
    );
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("blocks a developer with 403 and writes nothing", async () => {
    const response = await approveRoute(
      approveRequest(
        "payment-integration",
        { rationale: "Looks fine.", selectedMitigations: ["Verify raw-body webhook HMAC signatures"] },
        sessionHeaders("developer"),
      ),
      taskParams("payment-integration"),
    );

    expect(response.status).toBe(403);
    const json = await response.json();
    expect(json.code).toBe("FORBIDDEN");
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("requires at least one acknowledged mitigation (400)", async () => {
    const response = await approveRoute(
      approveRequest("payment-integration", { rationale: "Shipping it." }),
      taskParams("payment-integration"),
    );

    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.code).toBe("MITIGATION_REQUIRED");
    expect(json.allowedMitigations).toHaveLength(2);
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("rejects an unacknowledged mitigation (400)", async () => {
    const response = await approveRoute(
      approveRequest("payment-integration", { rationale: "Shipping it.", selectedMitigations: ["Skip reviews"] }),
      taskParams("payment-integration"),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("MITIGATION_NOT_RECOMMENDED");
  });

  it("rejects an invalid JSON body", async () => {
    const response = await approveRoute(approveRequest("payment-integration", "{not-json"), taskParams("payment-integration"));
    expect(response.status).toBe(400);
  });

  it("returns 404 for an unknown task", async () => {
    const response = await approveRoute(
      approveRequest("does-not-exist", { rationale: "Reviewed.", selectedMitigations: ["x"] }),
      taskParams("does-not-exist"),
    );
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("TASK_NOT_FOUND");
  });

  it("approves for a security reviewer and returns the chained audit entry", async () => {
    const response = await approveRoute(
      approveRequest(
        "payment-integration",
        {
          rationale: "HMAC verification and idempotency reviewed with the payments team.",
          selectedMitigations: ["Verify raw-body webhook HMAC signatures", "Enforce idempotency keys & ledger reconciliation"],
        },
        sessionHeaders("security_reviewer", "reviewer@example.com"),
      ),
      taskParams("payment-integration"),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.ok).toBe(true);
    expect(json.decision).toBe("APPROVED");
    expect(json.entry.taskId).toBe("payment-integration");
    expect(json.entry.actorEmail).toBe("reviewer@example.com");
    expect(json.entry.role).toBe("security_reviewer");
    expect(json.entry.selectedMitigations).toHaveLength(2);
    expect(json.entry.prevHash).toBe("0".repeat(64));
    expect(json.chain.verified).toBe(true);
    expect(json.chain.checked).toBe(1);
    expect(json.store.mode).toBe("local-memory");
    expect(json.sideEffects.enqueue.queued).toBe(true);

    const stored = await runtime.ledger.list();
    expect(stored).toHaveLength(1);
    expect(stored[0].entryHash).toBe(json.entry.entryHash);
  });

  it("chains two approvals from different reviewers", async () => {
    const first = await approveRoute(
      approveRequest("authentication", { rationale: "Session policy reviewed.", selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"] }),
      taskParams("authentication"),
    );
    const second = await approveRoute(
      approveRequest(
        "authorization-system",
        { rationale: "Default-deny matrix reviewed with platform.", selectedMitigations: ["Default-deny policy evaluation on every route"] },
        sessionHeaders("admin"),
      ),
      taskParams("authorization-system"),
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstJson = await first.json();
    const secondJson = await second.json();
    expect(secondJson.entry.prevHash).toBe(firstJson.entry.entryHash);
    expect(secondJson.chain.checked).toBe(2);
    expect(secondJson.chain.verified).toBe(true);
  });

  it("reports side-effect warnings without failing the decision", async () => {
    setGovernanceRuntime(
      createTestRuntime({
        sideEffects: stubSideEffects({
          enqueue: { attempted: true, queued: false, reason: "Redis is unavailable" },
          state: { attempted: true, updated: false, reason: "Redis is unavailable" },
          warnings: ["Redis unavailable: connect ECONNREFUSED"],
        }),
      }),
    );

    const response = await approveRoute(
      approveRequest("authentication", { rationale: "Reviewed.", selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"] }),
      taskParams("authentication"),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.sideEffects.warnings[0]).toContain("ECONNREFUSED");
    expect(json.chain.verified).toBe(true);
  });
});

describe("POST /api/tasks/[id]/reject", () => {
  it("blocks a developer with 403", async () => {
    const response = await rejectRoute(
      jsonRequest("http://localhost/api/tasks/authentication/reject", { rationale: "Not ready." }, sessionHeaders("developer")),
      taskParams("authentication"),
    );
    expect(response.status).toBe(403);
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("allows a reviewer to reject without acknowledging a mitigation", async () => {
    const response = await rejectRoute(
      jsonRequest(
        "http://localhost/api/tasks/authentication/reject",
        { rationale: "Session token rotation is unspecified; rejecting until the design is complete." },
        sessionHeaders("security_reviewer"),
      ),
      taskParams("authentication"),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.decision).toBe("REJECTED");
    expect(json.entry.decision).toBe("REJECTED");
    expect(json.entry.selectedMitigations).toEqual([]);
    expect(json.entry.rationale).toContain("rejecting until");
    expect(json.chain.verified).toBe(true);
  });

  it("requires a rationale", async () => {
    const response = await rejectRoute(
      jsonRequest("http://localhost/api/tasks/authentication/reject", { rationale: "" }, sessionHeaders("admin")),
      taskParams("authentication"),
    );
    expect(response.status).toBe(400);
  });

  it("returns 401 without identity headers", async () => {
    const response = await rejectRoute(
      jsonRequest("http://localhost/api/tasks/authentication/reject", { rationale: "Nope." }, {}),
      taskParams("authentication"),
    );
    expect(response.status).toBe(401);
  });
});
