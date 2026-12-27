// Audit ledger storage: append-only, hash-chained.
//
// Two implementations ship in Phase 3:
//   * `InMemoryAuditLedgerStore` — deterministic, used by unit tests.
//   * `FileAuditLedgerStore`    — the sandbox fallback when PostgreSQL/Prisma is
//                                 unavailable; persists a JSON ledger so the
//                                 chain survives browser reloads and restarts.
// The Prisma-backed store lives in `lib/audit/prismaStore.ts` and is selected
// automatically when a database is reachable (see `lib/governance/runtime.ts`).
//
// Every implementation computes `prevHash`/`entryHash` *inside* `append()` while
// holding a store-level lock, so concurrent approvals cannot fork the chain.

import {
  dirnamePath,
  getAsyncFs,
  joinPath,
  nodeMkdir,
  nodeReadFile,
  nodeRename,
  nodeUnlink,
  nodeWriteFile,
  relativePath,
  resolvePath,
  safeCwd,
  safePid,
} from "../nodeBuiltins";
import { chainEntry } from "./hashChain";
import type { AuditEntry, AuditEntryDraft, AuditStoreInfo } from "./types";

export interface AuditLedgerStore {
  readonly info: AuditStoreInfo;
  /** Chains the draft onto the ledger head and persists it. */
  append(draft: AuditEntryDraft): Promise<AuditEntry>;
  /** All entries in chain order. */
  list(): Promise<AuditEntry[]>;
  listByProject(projectId: string | null): Promise<AuditEntry[]>;
  listByTask(taskId: string): Promise<AuditEntry[]>;
}

export function cloneEntry(entry: AuditEntry): AuditEntry {
  return {
    ...entry,
    selectedMitigations: [...entry.selectedMitigations],
    riskSnapshot: { ...entry.riskSnapshot, recommendedMitigations: [...entry.riskSnapshot.recommendedMitigations] },
  };
}

function headOf(entries: readonly AuditEntry[]): AuditEntry | null {
  return entries.length > 0 ? entries[entries.length - 1] : null;
}

/** Shared implementation of the project/task filters. */
export function filterByProject(entries: readonly AuditEntry[], projectId: string | null): AuditEntry[] {
  return entries.filter((entry) => entry.projectId === projectId).map(cloneEntry);
}

export function filterByTask(entries: readonly AuditEntry[], taskId: string): AuditEntry[] {
  return entries.filter((entry) => entry.taskId === taskId).map(cloneEntry);
}

export function isAuditEntryShape(value: unknown): value is AuditEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    typeof entry.taskId === "string" &&
    typeof entry.actorId === "string" &&
    typeof entry.actorEmail === "string" &&
    typeof entry.role === "string" &&
    (entry.decision === "APPROVED" || entry.decision === "REJECTED") &&
    typeof entry.rationale === "string" &&
    Array.isArray(entry.selectedMitigations) &&
    typeof entry.riskSnapshot === "object" &&
    entry.riskSnapshot !== null &&
    typeof entry.prevHash === "string" &&
    typeof entry.entryHash === "string" &&
    typeof entry.createdAt === "string"
  );
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Serializes async operations so appends (and file writes) never interleave. */
class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export class InMemoryAuditLedgerStore implements AuditLedgerStore {
  readonly info: AuditStoreInfo = {
    kind: "memory",
    description: "In-process audit ledger. Deterministic; entries are lost when the process exits.",
    durable: false,
  };

  private entries: AuditEntry[];
  private readonly queue = new SerialQueue();

  constructor(initialEntries: readonly AuditEntry[] = []) {
    this.entries = initialEntries.map(cloneEntry);
  }

  async append(draft: AuditEntryDraft): Promise<AuditEntry> {
    return this.queue.run(async () => {
      const entry = chainEntry(headOf(this.entries), draft);
      this.entries.push(entry);
      return cloneEntry(entry);
    });
  }

  async list(): Promise<AuditEntry[]> {
    return this.queue.run(async () => this.entries.map(cloneEntry));
  }

  async listByProject(projectId: string | null): Promise<AuditEntry[]> {
    return this.queue.run(async () => filterByProject(this.entries, projectId));
  }

  async listByTask(taskId: string): Promise<AuditEntry[]> {
    return this.queue.run(async () => filterByTask(this.entries, taskId));
  }
}

export interface FileAuditLedgerStoreOptions {
  /** Absolute or cwd-relative path of the JSON ledger. */
  filePath?: string;
}

export const DEFAULT_LEDGER_PATH = joinPath(".governance", "audit-ledger.json");

/**
 * JSON-file ledger used when PostgreSQL/Prisma is unavailable (sandbox default).
 * Writes are atomic (tmp file + rename) and fail loudly on a corrupt ledger —
 * an unreadable audit trail must never be silently reset.
 */
export class FileAuditLedgerStore implements AuditLedgerStore {
  readonly info: AuditStoreInfo;
  readonly filePath: string;

  private store: InMemoryAuditLedgerStore | null = null;
  private loading: Promise<InMemoryAuditLedgerStore> | null = null;
  private readonly queue = new SerialQueue();

  constructor(options: FileAuditLedgerStoreOptions = {}) {
    this.filePath = resolvePath(safeCwd(), options.filePath ?? DEFAULT_LEDGER_PATH);
    this.info = {
      kind: "file",
      description: `Local JSON audit ledger at ${relativePath(safeCwd(), this.filePath) || this.filePath} (Prisma/PostgreSQL unavailable).`,
      durable: true,
    };
  }

  private async load(): Promise<InMemoryAuditLedgerStore> {
    if (this.store) return this.store;
    if (!this.loading) this.loading = this.read();
    this.store = await this.loading;
    return this.store;
  }

  private async read(): Promise<InMemoryAuditLedgerStore> {
    // No filesystem in this runtime (Cloudflare Edge without a reachable
    // database): degrade to the in-memory store, mirroring the sync local
    // fallbacks in `lib/governance/{projects,taskRegistry}.ts`. On Node the
    // builtin is present and the corrupt-ledger fail-loud behavior below is
    // unchanged.
    if (!getAsyncFs()) return new InMemoryAuditLedgerStore();
    let raw: string;
    try {
      raw = await nodeReadFile(this.filePath);
    } catch (error) {
      if (isNotFound(error)) return new InMemoryAuditLedgerStore();
      throw new Error(`Unable to read the audit ledger at ${this.filePath}: ${(error as Error).message}`);
    }

    if (raw.trim() === "") return new InMemoryAuditLedgerStore();

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Audit ledger at ${this.filePath} is not valid JSON; refusing to overwrite it.`);
    }

    const entries = (parsed as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries) || !entries.every(isAuditEntryShape)) {
      throw new Error(`Audit ledger at ${this.filePath} is malformed; refusing to overwrite it.`);
    }
    return new InMemoryAuditLedgerStore(entries);
  }

  private async persist(store: InMemoryAuditLedgerStore): Promise<void> {
    // Edge/no-filesystem: entries already live in the in-memory store above;
    // there is simply nowhere durable to write them (see `read()`).
    if (!getAsyncFs()) return;
    const entries = await store.list();
    const tmpPath = `${this.filePath}.${safePid()}.${Date.now()}.tmp`;
    await nodeMkdir(dirnamePath(this.filePath));
    try {
      await nodeWriteFile(tmpPath, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries }, null, 2)}\n`);
      await nodeRename(tmpPath, this.filePath);
    } catch (error) {
      await nodeUnlink(tmpPath).catch(() => undefined);
      throw error;
    }
  }

  async append(draft: AuditEntryDraft): Promise<AuditEntry> {
    return this.queue.run(async () => {
      const store = await this.load();
      const entry = await store.append(draft);
      await this.persist(store);
      return entry;
    });
  }

  async list(): Promise<AuditEntry[]> {
    return (await this.load()).list();
  }

  async listByProject(projectId: string | null): Promise<AuditEntry[]> {
    return (await this.load()).listByProject(projectId);
  }

  async listByTask(taskId: string): Promise<AuditEntry[]> {
    return (await this.load()).listByTask(taskId);
  }
}
