import { describe, expect, it, vi } from "vitest";
import { chainEntry, verifyChain } from "@lib/audit/hashChain";
import { InMemoryAuditLedgerStore, cloneEntry, type AuditLedgerStore } from "@lib/audit/store";
import type { AuditEntry, AuditEntryDraft } from "@lib/audit/types";
import {
  approveTask,
  createEntryId,
  recordDecision,
  rejectTask,
  validateMitigations,
} from "@lib/governance/approvalService";
import { type GovernanceTask, type GovernanceTaskRepository } from "@lib/governance/tasks";
import { makeActor } from "./actorFactory";
import { FixtureTaskRepository, storedTask, stubSideEffects } from "./helpers";

const REVIEWER = makeActor("security_reviewer");
const DEVELOPER = makeActor("developer");
const ADMIN = makeActor("admin");

function deps(overrides: { tasks?: GovernanceTaskRepository; ledger?: AuditLedgerStore } = {}) {
  const ledger = overrides.ledger ?? new InMemoryAuditLedgerStore();
  return {
    tasks: overrides.tasks ?? new FixtureTaskRepository(),
    ledger,
    sideEffects: stubSideEffects(),
    now: () => new Date("2026-12-24T10:00:00.000Z"),
  };
}

/** Mutable in-memory store used to simulate out-of-band edits or I/O failures. */
function stubLedger(initial: AuditEntry[] = []): AuditLedgerStore & { entries: AuditEntry[] } {
  const entries = initial.map(cloneEntry);
  return {
    entries,
    info: { kind: "memory", description: "stub ledger", durable: false },
    async append(draft: AuditEntryDraft) {
      const entry = chainEntry(entries.length > 0 ? entries[entries.length - 1] : null, draft);
      entries.push(entry);
      return cloneEntry(entry);
    },
    async list() {
      return entries.map(cloneEntry);
    },
    async listByProject(projectId: string | null) {
      return entries.filter((entry) => entry.projectId === projectId).map(cloneEntry);
    },
    async listByTask(taskId: string) {
      return entries.filter((entry) => entry.taskId === taskId).map(cloneEntry);
    },
  };
}

describe("approval requires acknowledgements", () => {
  it("rejects an approval with no acknowledged mitigation", async () => {
    const dependencies = deps();
    const outcome = await approveTask({ taskId: "payment-integration", actor: REVIEWER, rationale: "Ship it." }, dependencies);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.status).toBe(400);
    expect(outcome.code).toBe("MITIGATION_REQUIRED");
    expect(outcome.details?.allowedMitigations).toEqual([
      "Verify raw-body webhook HMAC signatures",
      "Enforce idempotency keys & ledger reconciliation",
    ]);
    expect(await dependencies.ledger.list()).toHaveLength(0);
  });

  it("rejects a mitigation the task does not recommend", async () => {
    const dependencies = deps();
    const outcome = await approveTask(
      {
        taskId: "payment-integration",
        actor: REVIEWER,
        rationale: "Reviewed with finance.",
        selectedMitigations: ["Disable all logging"],
      },
      dependencies,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.status).toBe(400);
    expect(outcome.code).toBe("MITIGATION_NOT_RECOMMENDED");
    expect(outcome.details?.invalidMitigations).toEqual(["Disable all logging"]);
    expect(await dependencies.ledger.list()).toHaveLength(0);
  });

  it("requires a rationale for both decisions", async () => {
    const dependencies = deps();
    const approve = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "   ",
        selectedMitigations: ["HttpOnly, Secure, SameSite=Lax cookies + MFA review"],
      },
      dependencies,
    );
    expect(approve.ok).toBe(false);
    if (!approve.ok) expect(approve.code).toBe("RATIONALE_REQUIRED");

    const reject = await rejectTask({ taskId: "authentication", actor: REVIEWER, rationale: "" }, dependencies);
    expect(reject.ok).toBe(false);
    if (!reject.ok) expect(reject.code).toBe("RATIONALE_REQUIRED");
  });

  it("accepts a mitigation regardless of casing and records the canonical text", async () => {
    const dependencies = deps();
    const outcome = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "Cookie flags verified.",
        selectedMitigations: ["  httponly, secure, samesite=lax cookies + mfa review "],
      },
      dependencies,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.entry.selectedMitigations).toEqual(["HttpOnly, Secure, SameSite=Lax cookies + MFA review"]);
  });

  it("validateMitigations can be used standalone (peer-review checks)", () => {
    const task: GovernanceTask = storedTask({ recommendedMitigations: ["Review the migration"] });
    const ok = validateMitigations(task, ["review the migration"], { required: true });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.mitigations).toEqual(["Review the migration"]);
    expect(validateMitigations(task, [], { required: false }).ok).toBe(true);
    expect(validateMitigations(task, [], { required: true }).ok).toBe(false);
  });
});

describe("RBAC enforcement in the service", () => {
  it("forbids a developer from approving", async () => {
    const dependencies = deps();
    const outcome = await approveTask(
      {
        taskId: "authorization-system",
        actor: DEVELOPER,
        rationale: "Looks fine to me.",
        selectedMitigations: ["Centralized permission matrix + IDOR test suite"],
      },
      dependencies,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.status).toBe(403);
    expect(outcome.code).toBe("FORBIDDEN");
    expect(outcome.message).toContain("security_reviewer");
    expect(await dependencies.ledger.list()).toHaveLength(0);
  });

  it("forbids a developer from rejecting", async () => {
    const dependencies = deps();
    const outcome = await rejectTask({ taskId: "authorization-system", actor: DEVELOPER, rationale: "Not ready." }, dependencies);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.status).toBe(403);
    expect(await dependencies.ledger.list()).toHaveLength(0);
  });

  it("allows a security reviewer and an admin", async () => {
    const dependencies = deps();
    const reviewer = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "Flags verified.",
        selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"],
      },
      dependencies,
    );
    expect(reviewer.ok).toBe(true);

    const admin = await approveTask(
      {
        taskId: "payment-integration",
        actor: ADMIN,
        rationale: "Countersigned with finance.",
        selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
      },
      dependencies,
    );
    expect(admin.ok).toBe(true);
    if (!admin.ok || !reviewer.ok) return;
    expect(reviewer.entry.role).toBe("security_reviewer");
    expect(admin.entry.role).toBe("admin");
  });

  it("denies actors the store does not know", async () => {
    const unknownActorRepo: GovernanceTaskRepository = {
      kind: "database",
      async findTask() {
        return storedTask({ id: "authentication", riskLevel: "HIGH", recommendedMitigations: ["Rotate secrets"] });
      },
      async resolveActor() {
        return null;
      },
      async setTaskStatus() {
        return false;
      },
    };
    const outcome = await approveTask(
      { taskId: "authentication", actor: REVIEWER, rationale: "Reviewed.", selectedMitigations: ["Rotate secrets"] },
      deps({ tasks: unknownActorRepo }),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("ACTOR_UNKNOWN");
  });

  it("uses the role from the authoritative store, not the claimed one", async () => {
    const persistedDeveloper: GovernanceTaskRepository = {
      kind: "database",
      async findTask() {
        return storedTask({ id: "authentication", riskLevel: "HIGH", recommendedMitigations: ["Rotate secrets"] });
      },
      async resolveActor(actor) {
        return { id: "u1", email: actor.email, role: "developer" };
      },
      async setTaskStatus() {
        return false;
      },
    };
    const outcome = await approveTask(
      { taskId: "authentication", actor: makeActor("admin"), rationale: "Reviewed.", selectedMitigations: ["Rotate secrets"] },
      deps({ tasks: persistedDeveloper }),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("FORBIDDEN");
  });
});

describe("audit ledger writes", () => {
  it("records decision, actor, rationale, mitigations and risk snapshot", async () => {
    const dependencies = deps();
    const outcome = await approveTask(
      {
        taskId: "payment-integration",
        actor: makeActor("security_reviewer", "reviewer@example.com"),
        rationale: "HMAC + idempotency verified with the payments team.",
        selectedMitigations: [
          "Verify raw-body webhook HMAC signatures",
          "Enforce idempotency keys & ledger reconciliation",
        ],
      },
      dependencies,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const { entry } = outcome;
    expect(entry.taskId).toBe("payment-integration");
    expect(entry.projectId).toBe("demo-project");
    expect(entry.decision).toBe("APPROVED");
    expect(entry.role).toBe("security_reviewer");
    expect(entry.actorEmail).toBe("reviewer@example.com");
    expect(entry.rationale).toBe("HMAC + idempotency verified with the payments team.");
    expect(entry.selectedMitigations).toHaveLength(2);
    expect(entry.riskSnapshot).toMatchObject({
      taskTitle: "Payment Integration",
      riskLevel: "HIGH",
      riskScore: 94,
      taskSource: "local-registry",
      projectId: "demo-project",
      actorEmail: "reviewer@example.com",
    });
    expect(entry.prevHash).toBe("0".repeat(64));
    expect(outcome.verification.valid).toBe(true);
    expect(outcome.taskStatusUpdated).toBe(true); // the fixture repository is writables

    const stored = await dependencies.ledger.list();
    expect(stored).toHaveLength(1);
    expect(stored[0].entryHash).toBe(entry.entryHash);
  });

  it("chains consecutive decisions and stays verifiable", async () => {
    const dependencies = deps();
    const first = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "First review.",
        selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"],
      },
      dependencies,
    );
    const second = await rejectTask(
      { taskId: "payment-integration", actor: ADMIN, rationale: "Webhook verification is missing." },
      dependencies,
    );

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(second.entry.prevHash).toBe(first.entry.entryHash);
    expect(second.entry.decision).toBe("REJECTED");
    expect(second.entry.selectedMitigations).toEqual([]);

    const entries = await dependencies.ledger.list();
    expect(entries).toHaveLength(2);
    expect(verifyChain(entries).valid).toBe(true);
    expect(second.verification.checked).toBe(2);
  });

  it("marks a tampered ledger as invalid in the returned verification", async () => {
    const ledger = stubLedger();
    const dependencies = deps({ ledger });
    const first = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "First review.",
        selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"],
      },
      dependencies,
    );
    expect(first.ok).toBe(true);

    // Out-of-band edit, as someone with direct database access could do.
    ledger.entries[0] = { ...ledger.entries[0], rationale: "Nothing to see here." };

    const second = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "Second review.",
        selectedMitigations: ["HttpOnly, Secure, SameSite=Lax cookies + MFA review"],
      },
      { ...dependencies, ledger },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.verification.valid).toBe(false);
    expect(second.verification.break?.reason).toBe("hash_mismatch");
    expect(second.verification.break?.index).toBe(0);
  });

  it("invokes post-decision side effects with the stored entry", async () => {
    const sideEffects = vi.fn(async () => ({
      enqueue: { attempted: true, queued: true, jobId: "dev-1" },
      state: { attempted: true, updated: true },
      warnings: [],
    }));
    const dependencies = { ...deps(), sideEffects };
    const outcome = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "Approved with guardrails.",
        selectedMitigations: ["HttpOnly, Secure, SameSite=Lax cookies + MFA review"],
      },
      dependencies,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(sideEffects).toHaveBeenCalledTimes(1);
    const call = sideEffects.mock.calls[0] as unknown as [{ entry: AuditEntry; task: GovernanceTask }];
    expect(call[0].entry.id).toBe(outcome.entry.id);
    expect(call[0].task.id).toBe("authentication");
    expect(outcome.sideEffects?.enqueue.queued).toBe(true);
  });

  it("keeps the decision when side effects throw", async () => {
    const dependencies = {
      ...deps(),
      sideEffects: async () => {
        throw new Error("redis exploded");
      },
    };
    const outcome = await approveTask(
      {
        taskId: "authentication",
        actor: REVIEWER,
        rationale: "Approved with guardrails.",
        selectedMitigations: ["HttpOnly, Secure, SameSite=Lax cookies + MFA review"],
      },
      dependencies,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sideEffects?.warnings[0]).toContain("redis exploded");
    expect(await dependencies.ledger.list()).toHaveLength(1);
  });
});

describe("task gating", () => {
  it("returns 404 for an unknown task", async () => {
    const outcome = await approveTask(
      { taskId: "nope", actor: REVIEWER, rationale: "Trying anyway.", selectedMitigations: ["x"] },
      deps(),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(404);
      expect(outcome.code).toBe("TASK_NOT_FOUND");
    }
  });

  it("refuses to gate LOW-risk tasks", async () => {
    const lowRisk: GovernanceTaskRepository = {
      kind: "database",
      async findTask() {
        return storedTask({ riskLevel: "LOW", recommendedMitigations: ["Nothing"] });
      },
      async resolveActor(actor) {
        return { id: actor.id, email: actor.email, role: actor.role };
      },
      async setTaskStatus() {
        return true;
      },
    };
    const outcome = await approveTask(
      { taskId: "task-low", actor: REVIEWER, rationale: "Low risk.", selectedMitigations: ["Nothing"] },
      deps({ tasks: lowRisk }),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(409);
      expect(outcome.code).toBe("TASK_NOT_GATED");
    }
  });

  it("denies decisions when the ledger cannot be written", async () => {
    const ledger: AuditLedgerStore = {
      ...stubLedger(),
      async append() {
        throw new Error("disk full");
      },
    };
    const outcome = await recordDecision(
      {
        taskId: "authentication",
        actor: REVIEWER,
        decision: "APPROVED",
        rationale: "Reviewed.",
        selectedMitigations: ["Argon2id/bcrypt hashing & short-lived access tokens"],
      },
      { tasks: new FixtureTaskRepository(), ledger, sideEffects: stubSideEffects() },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(500);
      expect(outcome.code).toBe("LEDGER_ERROR");
      expect(outcome.message).toContain("disk full");
    }
  });
});

describe("entry identifiers", () => {
  it("creates sortable, unique ids", () => {
    const ids = Array.from({ length: 50 }, () => createEntryId(new Date("2026-12-24T10:00:00.000Z")));
    expect(new Set(ids).size).toBe(50);
    expect([...ids].sort()).toEqual(ids);
  });
});
