// Immutable audit ledger types (spec 01 `ApprovalAuditLog` + spec 04 hash chain).
// Pure data — no runtime logic lives here.

import type { Role } from "../auth/rbac";
import type { RiskLevel } from "../risk/types";

export type AuditDecision = "APPROVED" | "REJECTED";

/** Where the risk/mitigation data for an entry came from. */
export type TaskDataSource = "database" | "local-registry";

/** Risk context frozen at decision time, stored verbatim in the ledger. */
export interface AuditRiskSnapshot {
  taskTitle: string;
  riskLevel: RiskLevel;
  riskScore: number;
  recommendedMitigations: string[];
  taskSource: TaskDataSource;
  projectId: string | null;
  /**
   * Actor email, duplicated here because the Prisma `ApprovalAuditLog` table has
   * no email column. Storing it inside the (hashed) snapshot keeps the JSON and
   * Prisma stores byte-identical and immune to unrelated `User` row edits.
   */
  actorEmail: string;
}

/** A fully chained audit entry — what is persisted and returned by the API. */
export interface AuditEntry {
  id: string;
  taskId: string;
  projectId: string | null;
  actorId: string;
  /**
   * Phase 7: the acting `User` id (`ApprovalAuditLog.actorUserId`). Always
   * equals `actorId` for entries written by the approval service; optional
   * in the type so pre-Phase-7 ledger entries (which only have `actorId`)
   * still verify. Readers use `actorUserId ?? actorId`.
   */
  actorUserId?: string;
  actorEmail: string;
  role: Role;
  decision: AuditDecision;
  rationale: string;
  selectedMitigations: string[];
  riskSnapshot: AuditRiskSnapshot;
  /** Hash of the previous entry in the chain (GENESIS_HASH for the first). */
  prevHash: string;
  /** sha256 over the canonical form of this entry (excluding `entryHash`). */
  entryHash: string;
  createdAt: string;
}

/** An entry before the chain fields are computed by the ledger store. */
export type AuditEntryDraft = Omit<AuditEntry, "prevHash" | "entryHash">;

export type LedgerStoreKind = "prisma" | "file" | "memory";

export interface AuditStoreInfo {
  kind: LedgerStoreKind;
  /** Human-readable description surfaced by `GET /api/projects/[id]/audit`. */
  description: string;
  durable: boolean;
}
