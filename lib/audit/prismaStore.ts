// Prisma-backed audit ledger (`ApprovalAuditLog`, see prisma/schema.prisma).
//
// The client is typed structurally instead of importing Prisma's generated
// types: the sandbox cannot run `prisma generate` (the engine CDN is blocked),
// so the generated types are unavailable here. The shape below matches the
// delegates declared in the schema and is exercised through a fake client in
// tests. On a machine with a generated client, `PrismaClient` satisfies it.
//
// Mapping notes
//  - `actorEmail` has no column, so it is stored inside the hashed
//    `riskSnapshot` JSON (and mirrored on the entry) to keep round-trips exact.
//  - Phase 7: `projectId` and `actorUserId` are real columns. Reads prefer
//    the columns and fall back to the values frozen in `riskSnapshot` / the
//    related `TaskComponent.projectId` for pre-Phase-7 rows. Writes set both
//    the column and the snapshot so every store stays byte-identical.
//  - `entryHash` covers `role`, `createdAt` and the snapshot, so editing a role
//    or timestamp directly in the database is detected by `verifyChain`.

import { normalizeRole, type Role } from "../auth/rbac";
import type { RiskLevel } from "../risk/types";
import { chainEntry } from "./hashChain";
import { cloneEntry, filterByProject, filterByTask, type AuditLedgerStore } from "./store";
import type { AuditDecision, AuditEntry, AuditEntryDraft, AuditRiskSnapshot, AuditStoreInfo } from "./types";

export interface PrismaAuditRow {
  id: string;
  taskId: string;
  projectId?: string | null;
  /** Phase 7 column name; `actorId` is the pre-Phase-7 name. */
  actorUserId?: string;
  actorId?: string;
  role: string;
  decision: string;
  rationale?: string | null;
  selectedMitigations?: unknown;
  riskSnapshot?: unknown;
  prevHash: string;
  entryHash: string;
  createdAt?: Date | string | null;
  task?: { projectId?: string | null } | null;
}

export interface PrismaAuditDelegate {
  create(args: { data: Record<string, unknown> }): Promise<unknown>;
  findMany(args?: Record<string, unknown>): Promise<PrismaAuditRow[]>;
}

export interface PrismaUserDelegate {
  findUnique(args: Record<string, unknown>): Promise<unknown>;
}

export interface PrismaProjectDelegate {
  upsert?(args: Record<string, unknown>): Promise<unknown>;
  create?(args: Record<string, unknown>): Promise<unknown>;
  findUnique?(args: Record<string, unknown>): Promise<unknown>;
  findMany?(args?: Record<string, unknown>): Promise<unknown>;
  update?(args: Record<string, unknown>): Promise<unknown>;
  delete?(args: Record<string, unknown>): Promise<unknown>;
}

export interface PrismaTaskDelegate {
  findUnique(args: Record<string, unknown>): Promise<unknown>;
  findMany?(args?: Record<string, unknown>): Promise<unknown>;
  update(args: Record<string, unknown>): Promise<unknown>;
  upsert?(args: Record<string, unknown>): Promise<unknown>;
  deleteMany?(args: Record<string, unknown>): Promise<unknown>;
}

export interface PrismaLikeClient {
  approvalAuditLog: PrismaAuditDelegate;
  user: PrismaUserDelegate;
  taskComponent: PrismaTaskDelegate;
  project?: PrismaProjectDelegate;
  $connect?(): Promise<void>;
  $disconnect?(): Promise<void>;
  /**
   * Raw-query probe used by the governance runtime to test reachability
   * (`SELECT 1`). Typed loosely on purpose: the generated client's real
   * signature is generic (`$queryRawUnsafe<T>(…): PrismaPromise<T>`), so
   * callers must cast through `unknown` rather than asserting directly
   * (a direct assertion is rejected with TS2352 against generated types).
   */
  $queryRawUnsafe?(query: string, ...values: unknown[]): Promise<unknown>;
}

const RISK_LEVELS: readonly RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

function isRiskLevel(value: unknown): value is RiskLevel {
  return typeof value === "string" && (RISK_LEVELS as readonly string[]).includes(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readSnapshot(raw: unknown, fallbackProjectId: string | null): AuditRiskSnapshot {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<AuditRiskSnapshot>;
  return {
    taskTitle: typeof value.taskTitle === "string" ? value.taskTitle : "",
    riskLevel: isRiskLevel(value.riskLevel) ? value.riskLevel : "HIGH",
    riskScore: typeof value.riskScore === "number" ? value.riskScore : 0,
    recommendedMitigations: stringArray(value.recommendedMitigations),
    taskSource: value.taskSource === "demo-catalog" ? "demo-catalog" : "database",
    projectId: typeof value.projectId === "string" ? value.projectId : fallbackProjectId,
    actorEmail: typeof value.actorEmail === "string" ? value.actorEmail : "",
  };
}

/** Maps a database row onto the canonical ledger entry. */
export function mapAuditRow(row: PrismaAuditRow): AuditEntry {
  const taskProjectId = row.task?.projectId ?? null;
  const riskSnapshot = readSnapshot(row.riskSnapshot, taskProjectId);
  const createdAt = row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? "");
  const actorUserId = row.actorUserId ?? row.actorId ?? "";
  return {
    id: row.id,
    taskId: row.taskId,
    projectId: row.projectId ?? riskSnapshot.projectId ?? taskProjectId,
    actorId: actorUserId,
    actorUserId,
    actorEmail: riskSnapshot.actorEmail,
    role: normalizeRole(row.role) ?? (row.role as Role),
    decision: (row.decision === "REJECTED" ? "REJECTED" : "APPROVED") as AuditDecision,
    rationale: row.rationale ?? "",
    selectedMitigations: stringArray(row.selectedMitigations),
    riskSnapshot,
    prevHash: row.prevHash,
    entryHash: row.entryHash,
    createdAt,
  };
}

function toRow(entry: AuditEntry): Record<string, unknown> {
  const actorUserId = entry.actorUserId ?? entry.actorId;
  return {
    id: entry.id,
    taskId: entry.taskId,
    projectId: entry.projectId ?? entry.riskSnapshot.projectId ?? null,
    actorUserId,
    role: entry.role,
    decision: entry.decision,
    rationale: entry.rationale,
    selectedMitigations: [...entry.selectedMitigations],
    riskSnapshot: { ...entry.riskSnapshot, recommendedMitigations: [...entry.riskSnapshot.recommendedMitigations] },
    prevHash: entry.prevHash,
    entryHash: entry.entryHash,
    createdAt: new Date(entry.createdAt),
  };
}

class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export function createPrismaAuditLedgerStore(client: PrismaLikeClient): AuditLedgerStore {
  const queue = new SerialQueue();
  const info: AuditStoreInfo = {
    kind: "prisma",
    description: "PostgreSQL `ApprovalAuditLog` table via Prisma.",
    durable: true,
  };

  const readAll = async (): Promise<AuditEntry[]> => {
    const rows = await client.approvalAuditLog.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { task: { select: { projectId: true } } },
    });
    return rows.map(mapAuditRow);
  };

  return {
    info,
    async append(draft: AuditEntryDraft): Promise<AuditEntry> {
      return queue.run(async () => {
        const entries = await readAll();
        const entry = chainEntry(entries.length > 0 ? entries[entries.length - 1] : null, draft);
        await client.approvalAuditLog.create({ data: toRow(entry) });
        return cloneEntry(entry);
      });
    },
    async list(): Promise<AuditEntry[]> {
      return queue.run(readAll);
    },
    async listByProject(projectId: string | null): Promise<AuditEntry[]> {
      return queue.run(async () => filterByProject(await readAll(), projectId));
    },
    async listByTask(taskId: string): Promise<AuditEntry[]> {
      return queue.run(async () => filterByTask(await readAll(), taskId));
    },
  };
}
