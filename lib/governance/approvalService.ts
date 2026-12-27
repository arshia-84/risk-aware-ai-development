// Approval / rejection service (spec 04) — the only trusted writer of approval
// state.
//
// Guarantees enforced here, in order, before anything is persisted:
//   1. the actor is resolved against the authoritative store (unknown → deny);
//   2. RBAC: `security_reviewer` / `admin` may decide on gated tasks, and the
//      project's designated reviewer may decide HIGH-risk tasks even when their
//      role is `developer` (Phase P4 — they opted in when accepting the
//      reviewer request);
//   3. the task exists and is actually gated (HIGH, or MEDIUM for peer review);
//   4. approvals acknowledge at least one *recommended* mitigation;
//   5. an immutable, hash-chained `ApprovalAuditLog` entry is appended.
//
// The service is pure orchestration over injected dependencies, so the tests
// exercise the real rules without a database, Redis, or Next.js runtime.

import { randomHex } from "../crypto/randomHex";
import type { AuditLedgerStore } from "../audit/store";
import { verifyChain, type ChainVerification } from "../audit/hashChain";
import type { AuditDecision, AuditEntry, AuditEntryDraft, AuditRiskSnapshot } from "../audit/types";
import type { Actor } from "../auth/actor";
import { authorizeApproval } from "../auth/rbac";
import type { GovernanceTask, GovernanceTaskRepository, ResolvedActor } from "./tasks";

export const MIN_RATIONALE_LENGTH = 5;
export const MAX_RATIONALE_LENGTH = 2_000;
export const MAX_MITIGATIONS = 32;

export type ApprovalErrorCode =
  | "ACTOR_UNKNOWN"
  | "FORBIDDEN"
  | "NOT_DESIGNATED_REVIEWER"
  | "TASK_NOT_FOUND"
  | "TASK_NOT_GATED"
  | "MITIGATION_REQUIRED"
  | "MITIGATION_NOT_RECOMMENDED"
  | "RATIONALE_REQUIRED"
  | "LEDGER_ERROR";

export type ApprovalErrorStatus = 400 | 403 | 404 | 409 | 500;

export interface ApprovalFailure {
  ok: false;
  status: ApprovalErrorStatus;
  code: ApprovalErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface SideEffectReport {
  enqueue: { attempted: boolean; queued: boolean; jobId?: string; reason?: string };
  state: { attempted: boolean; updated: boolean; reason?: string };
  warnings: string[];
}

export type DecisionSideEffects = (input: { entry: AuditEntry; task: GovernanceTask }) => Promise<SideEffectReport>;

/** Phase P2: an ACCEPTED review request's designated approver for a project. */
export interface DesignatedReviewer {
  reviewerId: string | null;
  reviewerUsername: string;
  reviewerEmail?: string | null;
}

export interface ApprovalDeps {
  tasks: GovernanceTaskRepository;
  ledger: AuditLedgerStore;
  /**
   * Phase P2: when a project has an ACCEPTED review request, only that
   * reviewer (or an admin) may decide on its HIGH-risk tasks. Routes wire
   * this to the reviewer-request repository; absent = existing RBAC only.
   */
  findDesignatedReviewer?: (projectId: string) => Promise<DesignatedReviewer | null>;
  /** Optional post-decision integration (BullMQ enqueue / trusted state write). */
  sideEffects?: DecisionSideEffects;
  now?: () => Date;
  newEntryId?: () => string;
}

export interface ApprovalInput {
  taskId: string;
  actor: Actor;
  decision: AuditDecision;
  rationale: string;
  selectedMitigations?: string[];
}

export type ApprovalSuccess = {
  ok: true;
  entry: AuditEntry;
  task: GovernanceTask;
  verification: ChainVerification;
  sideEffects: SideEffectReport | null;
  taskStatusUpdated: boolean;
};

export type ApprovalOutcome = ApprovalSuccess | ApprovalFailure;

let entryCounter = 0;

/**
 * Lexicographically sortable, collision-resistant entry id: base36 time,
 * in-process counter, random suffix. Keeps ledger ordering stable when several
 * decisions land in the same millisecond.
 */
export function createEntryId(now: Date = new Date(), random: () => string = () => randomHex(4)): string {
  entryCounter = (entryCounter + 1) % 0xffff;
  return `${now.getTime().toString(36).padStart(9, "0")}-${entryCounter.toString(36).padStart(4, "0")}-${random()}`;
}

function failure(status: ApprovalErrorStatus, code: ApprovalErrorCode, message: string, details?: Record<string, unknown>): ApprovalFailure {
  return details ? { ok: false, status, code, message, details } : { ok: false, status, code, message };
}

function uniqueCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Validates acknowledged controls against the task's `recommendedMitigations`
 * and returns them in canonical (catalog) casing.
 */
export function validateMitigations(
  task: GovernanceTask,
  requested: readonly string[],
  options: { required: boolean },
): { ok: true; mitigations: string[] } | ApprovalFailure {
  if (requested.length > MAX_MITIGATIONS) {
    return failure(400, "MITIGATION_REQUIRED", `At most ${MAX_MITIGATIONS} mitigations may be acknowledged.`);
  }

  const acknowledged = uniqueCaseInsensitive(requested);
  if (acknowledged.length === 0) {
    if (!options.required) return { ok: true, mitigations: [] };
    return failure(
      400,
      "MITIGATION_REQUIRED",
      "Approval requires acknowledging at least one recommended security mitigation.",
      { allowedMitigations: task.recommendedMitigations },
    );
  }

  const canonical = new Map(task.recommendedMitigations.map((item) => [item.trim().toLowerCase(), item.trim()]));
  const unknown = acknowledged.filter((item) => !canonical.has(item.toLowerCase()));
  if (unknown.length > 0) {
    return failure(
      400,
      "MITIGATION_NOT_RECOMMENDED",
      "Every acknowledged mitigation must be one of the task's recommended mitigations.",
      { invalidMitigations: unknown, allowedMitigations: task.recommendedMitigations },
    );
  }

  return { ok: true, mitigations: acknowledged.map((item) => canonical.get(item.toLowerCase()) ?? item) };
}

function validateRationale(rationale: string, decision: AuditDecision): { ok: true; rationale: string } | ApprovalFailure {
  const trimmed = rationale.trim();
  if (trimmed.length < MIN_RATIONALE_LENGTH) {
    return failure(
      400,
      "RATIONALE_REQUIRED",
      `A rationale of at least ${MIN_RATIONALE_LENGTH} characters is required to record a ${decision.toLowerCase()} decision.`,
    );
  }
  return { ok: true, rationale: trimmed.slice(0, MAX_RATIONALE_LENGTH) };
}

/** True when `resolved` is the project's designated approver (id, handle, or email). */
function matchesDesignatedReviewer(
  resolved: ResolvedActor,
  designated: DesignatedReviewer,
): boolean {
  const matchesId = Boolean(designated.reviewerId) && designated.reviewerId === resolved.id;
  const matchesUsername =
    Boolean(designated.reviewerUsername) &&
    Boolean(resolved.username) &&
    designated.reviewerUsername.trim().toLowerCase() === String(resolved.username).trim().toLowerCase();
  const matchesEmail =
    Boolean(designated.reviewerEmail) &&
    designated.reviewerEmail!.trim().toLowerCase() === resolved.email.trim().toLowerCase();
  return matchesId || matchesUsername || matchesEmail;
}

export async function recordDecision(input: ApprovalInput, deps: ApprovalDeps): Promise<ApprovalOutcome> {
  const now = deps.now ?? (() => new Date());
  const newEntryId = deps.newEntryId ?? (() => createEntryId(now()));

  const resolved = await deps.tasks.resolveActor(input.actor);
  if (!resolved) {
    return failure(403, "ACTOR_UNKNOWN", "The acting user is not known to the governance store.");
  }

  const authorization = authorizeApproval(resolved.role);

  const task = await deps.tasks.findTask(input.taskId);
  if (!task) {
    return failure(404, "TASK_NOT_FOUND", `Task "${input.taskId}" was not found.`);
  }
  if (task.riskLevel === "LOW") {
    return failure(409, "TASK_NOT_GATED", "LOW-risk tasks are never gated and do not require an approval decision.");
  }

  // Phase P2/P4: a project with an ACCEPTED reviewer request has ONE
  // designated approver for HIGH-risk tasks. Admins always bypass; the
  // designated reviewer matches by user id, username, or email. Phase P4 lets
  // that designated reviewer decide even when their role is `developer` (they
  // opted in when accepting the request) — every other role still needs the
  // RBAC role above, and a non-designated user keeps 403 NOT_DESIGNATED_REVIEWER.
  // Without an accepted request the RBAC check is the whole gate (unchanged).
  let designated: DesignatedReviewer | null = null;
  if (task.riskLevel === "HIGH" && task.projectId && deps.findDesignatedReviewer) {
    designated = await deps.findDesignatedReviewer(task.projectId).catch(() => null);
  }
  const isDesignatedApprover = designated ? matchesDesignatedReviewer(resolved, designated) : false;

  if (designated && resolved.role !== "admin" && !isDesignatedApprover) {
    return failure(
      403,
      "NOT_DESIGNATED_REVIEWER",
      `Only the designated security reviewer (@${designated.reviewerUsername}) or an admin may approve HIGH-risk tasks in this project.`,
      { designatedReviewerUsername: designated.reviewerUsername, role: resolved.role },
    );
  }

  // Role gate. A developer is allowed only as this project's designated
  // reviewer (the branch above already returned when they are not).
  if (!authorization.allowed && !isDesignatedApprover) {
    return failure(403, "FORBIDDEN", authorization.reason, { requiredRoles: authorization.requiredRoles, role: resolved.role });
  }

  const mitigations = validateMitigations(task, input.selectedMitigations ?? [], {
    required: input.decision === "APPROVED",
  });
  if (!mitigations.ok) return mitigations;

  const rationale = validateRationale(String(input.rationale ?? ""), input.decision);
  if (!rationale.ok) return rationale;

  const riskSnapshot: AuditRiskSnapshot = {
    taskTitle: task.title,
    riskLevel: task.riskLevel,
    riskScore: task.riskScore,
    recommendedMitigations: [...task.recommendedMitigations],
    taskSource: task.source,
    projectId: task.projectId,
    actorEmail: resolved.email,
  };

  const draft: AuditEntryDraft = {
    id: newEntryId(),
    taskId: task.id,
    projectId: task.projectId,
    actorId: resolved.id,
    // Phase 7: persisted as `ApprovalAuditLog.actorUserId` in Prisma mode.
    actorUserId: resolved.id,
    actorEmail: resolved.email,
    role: resolved.role,
    decision: input.decision,
    rationale: rationale.rationale,
    selectedMitigations: mitigations.mitigations,
    riskSnapshot,
    createdAt: now().toISOString(),
  };

  let entry: AuditEntry;
  try {
    entry = await deps.ledger.append(draft);
  } catch (error) {
    return failure(500, "LEDGER_ERROR", `Unable to append the audit entry: ${(error as Error).message}`);
  }

  let verification: ChainVerification;
  try {
    verification = verifyChain(await deps.ledger.list());
  } catch (error) {
    verification = {
      valid: false,
      algorithm: "sha256",
      genesisHash: "0".repeat(64),
      checked: 0,
      headHash: entry.entryHash,
      break: { index: 0, entryId: entry.id, reason: "malformed_entry", detail: (error as Error).message },
    };
  }

  const taskStatusUpdated = await deps.tasks.setTaskStatus(task.id, input.decision).catch(() => false);

  let sideEffects: SideEffectReport | null = null;
  if (deps.sideEffects) {
    try {
      sideEffects = await deps.sideEffects({ entry, task });
    } catch (error) {
      sideEffects = {
        enqueue: { attempted: true, queued: false, reason: (error as Error).message },
        state: { attempted: true, updated: false, reason: (error as Error).message },
        warnings: [`Post-decision side effects failed: ${(error as Error).message}`],
      };
    }
  }

  return { ok: true, entry, task, verification, sideEffects, taskStatusUpdated };
}

export function approveTask(
  input: Omit<ApprovalInput, "decision">,
  deps: ApprovalDeps,
): Promise<ApprovalOutcome> {
  return recordDecision({ ...input, decision: "APPROVED" }, deps);
}

export function rejectTask(
  input: Omit<ApprovalInput, "decision">,
  deps: ApprovalDeps,
): Promise<ApprovalOutcome> {
  return recordDecision({ ...input, decision: "REJECTED" }, deps);
}
