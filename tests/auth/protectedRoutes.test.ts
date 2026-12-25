// Governance API authorization with real session semantics (Phase 6).
//   * no session            -> 401 UNAUTHENTICATED (approve, reject, execute, audit)
//   * developer session     -> 403 FORBIDDEN on approve/reject/audit
//   * reviewer / admin      -> may approve and export the audit ledger
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

import { POST as approveRoute } from "@/app/api/tasks/[id]/approve/route";
import { POST as rejectRoute } from "@/app/api/tasks/[id]/reject/route";
import { POST as executeRoute } from "@/app/api/tasks/[id]/execute/route";
import { GET as auditRoute } from "@/app/api/projects/[id]/audit/route";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { createTestRuntime, getRequest, jsonRequest, taskParams } from "../governance/helpers";
import { sessionHeaders, signedOut } from "./testSession";

let runtime: GovernanceRuntime;

const APPROVAL_BODY = {
  rationale: "HMAC verification and idempotency reviewed with the payments team.",
  selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
};

beforeEach(async () => {
  await resetRateLimitsForTests();
  runtime = createTestRuntime();
  setGovernanceRuntime(runtime);
});

afterEach(async () => {
  await resetGovernanceRuntime();
});

function approve(role: Parameters<typeof sessionHeaders>[0]) {
  return approveRoute(
    jsonRequest("http://localhost/api/tasks/payment-integration/approve", APPROVAL_BODY, sessionHeaders(role)),
    taskParams("payment-integration"),
  );
}

describe("unauthenticated requests get 401 on every governance endpoint", () => {
  it("approve", async () => {
    const response = await approve(null);
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("reject", async () => {
    const response = await rejectRoute(
      jsonRequest("http://localhost/api/tasks/payment-integration/reject", { rationale: "Not ready yet." }, sessionHeaders(null)),
      taskParams("payment-integration"),
    );
    expect(response.status).toBe(401);
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("execute", async () => {
    const response = await executeRoute(
      jsonRequest("http://localhost/api/tasks/payment-integration/execute", { title: "x" }, sessionHeaders(null)),
      taskParams("payment-integration"),
    );
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
  });

  it("audit export", async () => {
    const response = await auditRoute(
      getRequest("http://localhost/api/projects/demo-project/audit", sessionHeaders(null)),
      taskParams("demo-project"),
    );
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
  });

  it("ignores forged role headers when there is no session", async () => {
    signedOut();
    const response = await approveRoute(
      jsonRequest(
        "http://localhost/api/tasks/payment-integration/approve",
        APPROVAL_BODY,
        { "x-actor-email": "admin@example.com", "x-actor-role": "admin" },
      ),
      taskParams("payment-integration"),
    );
    expect(response.status).toBe(401);
  });
});

describe("authorization with a real session", () => {
  it("a developer cannot approve: 403 FORBIDDEN with the required roles", async () => {
    const response = await approve("developer");
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe("FORBIDDEN");
    expect(body.requiredRoles).toEqual(["security_reviewer", "admin"]);
    expect(await runtime.ledger.list()).toHaveLength(0);
  });

  it("a developer cannot export the audit ledger: 403", async () => {
    const response = await auditRoute(
      getRequest("http://localhost/api/projects/demo-project/audit", sessionHeaders("developer")),
      taskParams("demo-project"),
    );
    expect(response.status).toBe(403);
  });

  it("a security_reviewer can approve", async () => {
    const response = await approve("security_reviewer");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.role).toBe("security_reviewer");
    expect(body.entry.actorEmail).toBe("reviewer@example.com");
  });

  it("an admin can approve", async () => {
    const response = await approve("admin");
    expect(response.status).toBe(200);
    expect((await response.json()).entry.role).toBe("admin");
  });

  it("an authenticated developer may execute a task (role is not checked for execution)", async () => {
    const response = await executeRoute(
      jsonRequest("http://localhost/api/tasks/rename-label/execute", { title: "Rename a label", prompt: "Rename a display label" }, sessionHeaders("developer")),
      taskParams("rename-label"),
    );
    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
  });
});

// Keep the NextRequest import used for type parity with other route suites.
void NextRequest;
