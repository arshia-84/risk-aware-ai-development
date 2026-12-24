// Task + actor lookups used by the approval service.
//
// Two repositories exist:
//   * Prisma (`lib/governance/prismaTasks.ts`) — authoritative when a database
//     is reachable; the persisted `User.role` wins over a claimed header role.
//   * Demo catalog (`findDemoTask` in `./demoCatalog`) — the sandbox fallback
//     used when Prisma is unavailable, so `/demo` can exercise the real
//     governance endpoints without a database.

import type { Actor } from "../auth/actor";
import type { Role } from "../auth/rbac";
import type { RiskLevel } from "../risk/types";
import type { TaskDataSource } from "../audit/types";
import { findAnalyzedGovernanceTask, findDemoTask } from "./demoCatalog";

export interface GovernanceTask {
  id: string;
  projectId: string | null;
  title: string;
  /** Requirement text handed to the development worker on approval. */
  prompt: string;
  riskLevel: RiskLevel;
  riskScore: number;
  recommendedMitigations: string[];
  /** Provenance of the task/mitigation data (frozen into the audit snapshot). */
  source: TaskDataSource;
}

export interface ResolvedActor {
  id: string;
  email: string;
  role: Role;
  name?: string;
}

export type DecisionTaskStatus = "APPROVED" | "REJECTED";

export interface GovernanceTaskRepository {
  readonly kind: TaskDataSource;
  findTask(taskId: string): Promise<GovernanceTask | null>;
  /**
   * Resolves the actor against the authoritative store. `null` means the actor
   * is unknown there (deny). The returned role is what RBAC evaluates.
   */
  resolveActor(actor: Actor): Promise<ResolvedActor | null>;
  /** Best-effort status write; `false` when unsupported or the row is gone. */
  setTaskStatus(taskId: string, status: DecisionTaskStatus): Promise<boolean>;
}

/** Read-only repository over the static demo catalog + analyzed task registry. */
export class DemoTaskRepository implements GovernanceTaskRepository {
  readonly kind: TaskDataSource = "demo-catalog";

  async findTask(taskId: string): Promise<GovernanceTask | null> {
    return findDemoTask(taskId) ?? findAnalyzedGovernanceTask(taskId);
  }

  async resolveActor(actor: Actor): Promise<ResolvedActor | null> {
    // No user table is reachable: trust the (non-production) header identity.
    return { id: actor.id, email: actor.email, role: actor.role, ...(actor.name ? { name: actor.name } : {}) };
  }

  async setTaskStatus(): Promise<boolean> {
    return false;
  }
}
