// Shared helpers for the Phase 3 governance tests.
import { chainEntry } from "@lib/audit/hashChain";
import { InMemoryAuditLedgerStore } from "@lib/audit/store";
import type { AuditDecision, AuditEntry, AuditEntryDraft, AuditRiskSnapshot } from "@lib/audit/types";
import type { DecisionSideEffects, SideEffectReport } from "@lib/governance/approvalService";
import { createLocalProjectRepository, type GovernanceProjectRepository } from "@lib/governance/projects";
import type { GovernanceRuntime } from "@lib/governance/runtime";
import type { ReviewerRequestRepository } from "@lib/governance/reviewerRequests";
import { DemoTaskRepository, type GovernanceTask, type GovernanceTaskRepository } from "@lib/governance/tasks";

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
    tasks: options.tasks ?? new DemoTaskRepository(),
    ledger,
    sideEffects: options.sideEffects ?? stubSideEffects(),
    mode: "local-memory",
    // Phase 7: an isolated in-memory local project repository (honours an
    // explicit env, otherwise forces memory mode over whatever the shell has).
    projects:
      options.projects ??
      createLocalProjectRepository({ env: options.env ?? { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" } }),
    ...(options.reviewerRequests ? { reviewerRequests: options.reviewerRequests } : {}),
    info: () => ({ mode: "local-memory", ledger: ledger.info, taskSource: "demo-catalog", note: "test runtime" }),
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
    taskSource: "demo-catalog",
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
