// Shared helpers for the Phase 3 governance tests.
import { chainEntry } from "@lib/audit/hashChain";
import { InMemoryAuditLedgerStore } from "@lib/audit/store";
import type { AuditDecision, AuditEntry, AuditEntryDraft, AuditRiskSnapshot } from "@lib/audit/types";
import type { DecisionSideEffects, SideEffectReport } from "@lib/governance/approvalService";
import { createLocalProjectRepository, type GovernanceProjectRepository } from "@lib/governance/projects";
import type { GovernanceRuntime } from "@lib/governance/runtime";
import type { ReviewerRequestRepository } from "@lib/governance/reviewerRequests";
import { LocalTaskRepository, type GovernanceTask, type GovernanceTaskRepository, type ResolvedActor } from "@lib/governance/tasks";
import type { Actor } from "@lib/auth/actor";

/**
 * Phase P3: test-only task fixtures (the production code has no built-in
 * demo tasks any more). These three HIGH tasks mirror the mitigations the
 * governance route/service tests assert against.
 */
export const FIXTURE_TASKS: readonly GovernanceTask[] = [
  {
    id: "authentication",
    projectId: "demo-project",
    title: "Authentication",
    prompt: "Implement session issuance with password hashing, MFA review, and HttpOnly/SameSite cookie attributes.",
    riskLevel: "HIGH",
    riskScore: 88,
    recommendedMitigations: [
      "Argon2id/bcrypt hashing & short-lived access tokens",
      "HttpOnly, Secure, SameSite=Lax cookies + MFA review",
    ],
    source: "local-registry",
  },
  {
    id: "payment-integration",
    projectId: "demo-project",
    title: "Payment Integration",
    prompt: "Implement billing webhook verification with raw-body HMAC signature checks and idempotent subscription reconciliation.",
    riskLevel: "HIGH",
    riskScore: 94,
    recommendedMitigations: [
      "Verify raw-body webhook HMAC signatures",
      "Enforce idempotency keys & ledger reconciliation",
    ],
    source: "local-registry",
  },
  {
    id: "authorization-system",
    projectId: "demo-project",
    title: "Authorization System",
    prompt: "Implement a default-deny RBAC/ABAC policy engine with a centralized permission matrix and IDOR test coverage.",
    riskLevel: "HIGH",
    riskScore: 91,
    recommendedMitigations: [
      "Centralized permission matrix + IDOR test suite",
      "Default-deny policy evaluation on every route",
    ],
    source: "local-registry",
  },
];

/** In-memory task repository seeded with FIXTURE_TASKS, falling back to the real local registry. */
export class FixtureTaskRepository implements GovernanceTaskRepository {
  readonly kind = "local-registry" as const;
  private readonly tasks = new Map<string, GovernanceTask>();
  private readonly local: LocalTaskRepository;

  constructor(env: NodeJS.ProcessEnv = process.env, extraTasks: readonly GovernanceTask[] = []) {
    this.local = new LocalTaskRepository(env);
    for (const task of [...FIXTURE_TASKS, ...extraTasks]) {
      this.tasks.set(task.id, { ...task, recommendedMitigations: [...task.recommendedMitigations] });
    }
  }

  async findTask(taskId: string): Promise<GovernanceTask | null> {
    const fixture = this.tasks.get(taskId);
    if (fixture) return { ...fixture, recommendedMitigations: [...fixture.recommendedMitigations] };
    return this.local.findTask(taskId);
  }

  async resolveActor(actor: Actor): Promise<ResolvedActor | null> {
    return this.local.resolveActor(actor);
  }

  async setTaskStatus(taskId: string, status: "APPROVED" | "REJECTED"): Promise<boolean> {
    const existing = this.tasks.get(taskId);
    if (existing) {
      this.tasks.set(taskId, { ...existing, status });
      return true;
    }
    return this.local.setTaskStatus(taskId, status);
  }

  async saveHandoffPrompt(taskId: string, prompt: string, generatedAt: string): Promise<boolean> {
    const existing = this.tasks.get(taskId);
    if (existing) {
      this.tasks.set(taskId, { ...existing, handoffPrompt: prompt, handoffGeneratedAt: generatedAt });
      return true;
    }
    return this.local.saveHandoffPrompt(taskId, prompt, generatedAt);
  }
}

export const TEST_SIDE_EFFECTS: SideEffectReport = {
  enqueue: { attempted: true, queued: true, jobId: "dev-test-job" },
  state: { attempted: true, updated: true },
  warnings: [],
};

export function stubSideEffects(report: SideEffectReport = TEST_SIDE_EFFECTS): DecisionSideEffects {
  return async () => report;
}

export function createTestRuntime(options: { sideEffects?: DecisionSideEffects; tasks?: GovernanceTaskRepository; projects?: GovernanceProjectRepository; env?: NodeJS.ProcessEnv; reviewerRequests?: ReviewerRequestRepository } = {}): GovernanceRuntime {
  const ledger = new InMemoryAuditLedgerStore();
  return {
    tasks: options.tasks ?? new FixtureTaskRepository(),
    ledger,
    sideEffects: options.sideEffects ?? stubSideEffects(),
    mode: "local-memory",
    // Phase 7: an isolated in-memory local project repository (honours an
    // explicit env, otherwise forces memory mode over whatever the shell has).
    projects:
      options.projects ??
      createLocalProjectRepository({ env: options.env ?? { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" } }),
    ...(options.reviewerRequests ? { reviewerRequests: options.reviewerRequests } : {}),
    info: () => ({ mode: "local-memory", ledger: ledger.info, taskSource: "local-registry", note: "test runtime" }),
  };
}

export function jsonRequest(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  method: "POST" | "GET" = "POST",
): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
}

export function getRequest(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: "GET", headers });
}

export function taskParams(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

let sequence = 0;

export function makeDraft(overrides: Partial<AuditEntryDraft> = {}): AuditEntryDraft {
  sequence += 1;
  const snapshot: AuditRiskSnapshot = {
    taskTitle: "Payment Integration",
    riskLevel: "HIGH",
    riskScore: 94,
    recommendedMitigations: ["Verify raw-body webhook HMAC signatures"],
    taskSource: "local-registry",
    projectId: overrides.projectId ?? "demo-project",
    actorEmail: "reviewer@example.com",
  };
  return {
    id: `test-entry-${String(sequence).padStart(4, "0")}`,
    taskId: overrides.taskId ?? "payment-integration",
    projectId: overrides.projectId ?? "demo-project",
    actorId: "actor_test",
    actorEmail: "reviewer@example.com",
    role: "security_reviewer",
    decision: "APPROVED" as AuditDecision,
    rationale: "Reviewed the webhook HMAC plan with the platform team.",
    selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
    riskSnapshot: snapshot,
    createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, sequence)).toISOString(),
    ...overrides,
  };
}

/** Builds a correctly chained ledger from drafts. */
export function chainDrafts(drafts: readonly AuditEntryDraft[]): AuditEntry[] {
  const entries: AuditEntry[] = [];
  for (const draft of drafts) {
    entries.push(chainEntry(entries.length > 0 ? entries[entries.length - 1] : null, draft));
  }
  return entries;
}

export function storedTask(overrides: Partial<GovernanceTask> = {}): GovernanceTask {
  return {
    id: "task-low",
    projectId: "project-db",
    title: "Rename a label",
    prompt: "Rename a display label",
    riskLevel: "LOW",
    riskScore: 12,
    recommendedMitigations: [],
    source: "database",
    ...overrides,
  };
}
