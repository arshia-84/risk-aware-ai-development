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
import type { ComponentCategory, RiskDimensions, RiskLevel } from "../risk/types";
import type { TaskDataSource } from "../audit/types";
import {
  findAnalyzedGovernanceTask,
  findDemoTask,
  updateAnalyzedTaskHandoff,
  updateAnalyzedTaskStatus,
} from "./demoCatalog";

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
  // Phase 7: optional rich fields + ownership, populated when the backing
  // store carries them (local registry / Prisma columns). All optional so
  // existing repositories and test doubles remain valid.
  ownerId?: string;
  ownerEmail?: string;
  status?: string;
  domain?: string;
  category?: ComponentCategory;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  blastRadius?: string;
  blastRadiusScore?: number;
  affectedLayers?: string[];
  riskDimensions?: RiskDimensions;
  recommendedAction?: string;
  potentialConsequences?: string[];
  /**
   * Phase P1: cached handoff prompt (generated once, then served as-is) and
   * the ISO timestamp of that generation. Absent/empty means "not generated
   * yet" — only then is the AI called.
   */
  handoffPrompt?: string;
  handoffGeneratedAt?: string;
}

export interface ResolvedActor {
  id: string;
  email: string;
  role: Role;
  name?: string;
  /** Phase P2: persisted unique handle when the store carries one. */
  username?: string | null;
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
  /**
   * Phase P1: persists a generated handoff prompt so later requests are served
   * from the cache instead of calling the AI again. Optional (pre-P1 test
   * doubles keep compiling); `false` when the task has no writable row.
   */
  saveHandoffPrompt?(taskId: string, prompt: string, generatedAt: string): Promise<boolean>;
}

/**
 * Repository over the static demo catalog + analyzed task registry.
 * Phase 7: decision status writes now update the analyzed registry (and its
 * JSON backing file), so an approval survives a restart in no-DB mode
 * instead of living only in the audit ledger. Static catalog tasks have no
 * writable row and still report `false` (their gate state is read back from
 * the ledger by the dashboard/handoff code).
 */
export class DemoTaskRepository implements GovernanceTaskRepository {
  readonly kind: TaskDataSource = "demo-catalog";

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async findTask(taskId: string): Promise<GovernanceTask | null> {
    return findDemoTask(taskId) ?? findAnalyzedGovernanceTask(taskId, this.env);
  }

  async resolveActor(actor: Actor): Promise<ResolvedActor | null> {
    // No user table is reachable: trust the (non-production) header identity.
    return {
      id: actor.id,
      email: actor.email,
      role: actor.role,
      ...(actor.name ? { name: actor.name } : {}),
      ...(actor.username ? { username: actor.username } : {}),
    };
  }

  async setTaskStatus(taskId: string, status: DecisionTaskStatus): Promise<boolean> {
    return updateAnalyzedTaskStatus(taskId, status, this.env);
  }

  async saveHandoffPrompt(taskId: string, prompt: string, generatedAt: string): Promise<boolean> {
    return updateAnalyzedTaskHandoff(taskId, prompt, generatedAt, this.env);
  }
}
