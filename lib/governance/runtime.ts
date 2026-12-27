// Governance runtime wiring: which ledger/task store backs the approval
// endpoints in the current process.
//
// Selection order:
//   1. Prisma + PostgreSQL, when `DATABASE_URL` is set *and* the client
//      connects (probed with `SELECT 1`);
//   2. otherwise a deterministic local fallback: the analyzed task registry plus a
//      JSON-file audit ledger (`GOVERNANCE_AUDIT_STORE=file`, default) or an
//      in-memory ledger (`GOVERNANCE_AUDIT_STORE=memory`, used by tests).
//
// The fallback exists for environments without a reachable PostgreSQL (local
// dev without DATABASE_URL, tests). It is *documented* and surfaced by
// `GET /api/projects/[id]/audit`, which reports which store answered. The
// Prisma path uses the centralized Workers-compatible client from `lib/prisma.ts`
// (Neon serverless driver adapter + Rust-free client engine), so the same code
// runs on Node (Docker/dev/tests) and on Cloudflare Workers (OpenNext).
//
// Tests inject a runtime with `setGovernanceRuntime(...)`.
//
// Phase 7: both runtime builders hydrate the local analyzed-task registry
// from `.governance/analyzed-tasks.json` at startup (`loadAnalyzedTasksFromDisk`)
// and attach a project repository (`projects`). Hydrating in Prisma mode too
// is what makes the defensive `findTask` fallback (see `prismaTasks.ts`)
// effective after a store switch. `projects` is optional on the interface so
// pre-Phase-7 test doubles that build runtime literals keep compiling;
// `resolveProjectRepository` derives one for them.

import {
  DEFAULT_LEDGER_PATH,
  FileAuditLedgerStore,
  InMemoryAuditLedgerStore,
  type AuditLedgerStore,
} from "../audit/store";
import type { AuditStoreInfo, TaskDataSource } from "../audit/types";
import { createPrismaAuditLedgerStore, type PrismaLikeClient } from "../audit/prismaStore";
import type { DecisionSideEffects } from "./approvalService";
import { loadAnalyzedTasksFromDisk } from "./taskRegistry";
import {
  createLocalProjectRepository,
  createPrismaProjectRepository,
  type GovernanceProjectRepository,
} from "./projects";
import { createPrismaTaskRepository } from "./prismaTasks";
import { createDevelopmentSideEffects } from "./sideEffects";
import { LocalTaskRepository, type GovernanceTaskRepository } from "./tasks";
import {
  createLocalReviewerRequestRepository,
  createPrismaReviewerRequestRepository,
  getLocalReviewerRequestRepository,
  type ReviewerPrismaLikeClient,
  type ReviewerRequestRepository,
} from "./reviewerRequests";

export type PersistenceMode = "prisma" | "local-file" | "local-memory";

export interface GovernanceRuntime {
  tasks: GovernanceTaskRepository;
  ledger: AuditLedgerStore;
  sideEffects: DecisionSideEffects;
  mode: PersistenceMode;
  /** Phase 7 project store; optional for injected test doubles. */
  projects?: GovernanceProjectRepository;
  /** Phase P2: security-reviewer request store; optional for injected test doubles. */
  reviewerRequests?: ReviewerRequestRepository;
  info(): GovernanceRuntimeInfo;
}

/**
 * Returns the runtime's project repository, deriving one for runtimes that
 * were built without one (test doubles): Prisma runtimes expose their client
 * on `tasks.prismaClient`; everything else gets the local repository.
 */
export function resolveProjectRepository(
  runtime: GovernanceRuntime,
  env: NodeJS.ProcessEnv = process.env,
): GovernanceProjectRepository {
  if (runtime.projects) return runtime.projects;
  if (runtime.mode === "prisma") {
    const client = (runtime.tasks as unknown as { prismaClient?: PrismaLikeClient }).prismaClient;
    if (client) {
      return createPrismaProjectRepository(client, {
        fallback: createLocalProjectRepository({ env }),
        env,
      });
    }
  }
  return createLocalProjectRepository({ env });
}

/**
 * Returns the runtime's reviewer-request repository, deriving one for
 * runtimes built without one (test doubles): Prisma runtimes expose their
 * client on `tasks.prismaClient`; everything else gets the shared local
 * repository backed by the runtime's project store.
 */
export function resolveReviewerRequestRepository(
  runtime: GovernanceRuntime,
  env: NodeJS.ProcessEnv = process.env,
): ReviewerRequestRepository {
  if (runtime.reviewerRequests) return runtime.reviewerRequests;
  if (runtime.mode === "prisma") {
    const client = (runtime.tasks as unknown as { prismaClient?: PrismaLikeClient }).prismaClient;
    if (client) {
      return createPrismaReviewerRequestRepository(client as unknown as ReviewerPrismaLikeClient);
    }
  }
  const projects = resolveProjectRepository(runtime, env);
  return getLocalReviewerRequestRepository({
    findProject: async (projectId) => {
      const record = await projects.getById(projectId).catch(() => null);
      if (!record) return null;
      return {
        id: record.id,
        name: record.name,
        ownerId: record.ownerId,
        ...(record.ownerEmail ? { ownerEmail: record.ownerEmail } : {}),
      };
    },
  });
}

export interface GovernanceRuntimeInfo {
  mode: PersistenceMode;
  ledger: AuditStoreInfo;
  taskSource: TaskDataSource;
  note: string;
}

const PRISMA_PROBE_TIMEOUT_MS = 2_500;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function noteForMode(mode: PersistenceMode): string {
  switch (mode) {
    case "prisma":
      return "Approvals are persisted to PostgreSQL via Prisma (`ApprovalAuditLog`).";
    case "local-file":
      return "PostgreSQL/Prisma is unavailable in this environment: approvals are persisted to a local JSON audit ledger (deterministic sandbox fallback).";
    default:
      return "In-memory audit ledger (tests only): entries are discarded when the process exits.";
  }
}

/** Deterministic fallback runtime: analyzed task registry + local ledger. */
export function createLocalGovernanceRuntime(env: NodeJS.ProcessEnv = process.env): GovernanceRuntime {
  const storeMode = (env.GOVERNANCE_AUDIT_STORE ?? "file").trim().toLowerCase();
  const mode: PersistenceMode = storeMode === "memory" ? "local-memory" : "local-file";
  const ledger: AuditLedgerStore =
    mode === "local-memory"
      ? new InMemoryAuditLedgerStore()
      : new FileAuditLedgerStore({ filePath: env.GOVERNANCE_AUDIT_LEDGER_PATH || DEFAULT_LEDGER_PATH });

  // Phase 7: hydrate analyzed tasks from disk so a restart keeps them.
  loadAnalyzedTasksFromDisk(env);

  const projects = createLocalProjectRepository({ env });
  return {
    tasks: new LocalTaskRepository(env),
    ledger,
    sideEffects: createDevelopmentSideEffects({ env }),
    mode,
    projects,
    reviewerRequests: createLocalReviewerRequestRepository({
      findProject: async (projectId) => {
        const record = await projects.getById(projectId).catch(() => null);
        if (!record) return null;
        return {
          id: record.id,
          name: record.name,
          ownerId: record.ownerId,
          ...(record.ownerEmail ? { ownerEmail: record.ownerEmail } : {}),
        };
      },
    }),
    info: () => ({ mode, ledger: ledger.info, taskSource: "local-registry", note: noteForMode(mode) }),
  };
}

async function createPrismaRuntime(env: NodeJS.ProcessEnv): Promise<GovernanceRuntime | null> {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) return null;

  let client: PrismaLikeClient | null = null;
  try {
    // Centralized Workers-compatible client (Neon driver adapter + client
    // engine) — the only `PrismaClient` construction site is `lib/prisma.ts`.
    // Dynamic import keeps a missing/un-generated client on the fallback path.
    const { getPrismaClient } = await import("../prisma");
    // Cast through `unknown`: with a locally generated Prisma client the
    // direct assertion to the structural `PrismaLikeClient` is rejected
    // (TS2352 — the generated `$queryRawUnsafe<T>(…): PrismaPromise<T>`
    // signature does not sufficiently overlap the loose structural type).
    // `$queryRawUnsafe` is declared on `PrismaLikeClient` itself.
    const candidate = getPrismaClient(databaseUrl) as unknown as PrismaLikeClient;
    client = candidate;
    if (!candidate.$queryRawUnsafe) throw new Error("Prisma client has no $queryRawUnsafe (client not generated).");
    await withTimeout(candidate.$queryRawUnsafe("SELECT 1"), PRISMA_PROBE_TIMEOUT_MS);
  } catch {
    // No database (or no generated client): fall through to the local runtime.
    // Evict the cached shared client so a later retry rebuilds it from scratch.
    try {
      const { disconnectPrismaClient } = await import("../prisma");
      await disconnectPrismaClient(databaseUrl);
    } catch {
      // The client module itself is unavailable — nothing cached to evict.
    }
    return null;
  }

  const connected = client;
  const ledger = createPrismaAuditLedgerStore(connected);
  // Phase 7: hydrate the local registry so the defensive fallback lookup is
  // ready if a task analyzed during a database outage is requested now.
  loadAnalyzedTasksFromDisk(env);
  return {
    tasks: createPrismaTaskRepository(connected, env),
    ledger,
    sideEffects: createDevelopmentSideEffects({ env }),
    mode: "prisma",
    projects: createPrismaProjectRepository(connected, {
      fallback: createLocalProjectRepository({ env }),
      env,
    }),
    reviewerRequests: createPrismaReviewerRequestRepository(
      connected as unknown as ReviewerPrismaLikeClient,
    ),
    info: () => ({ mode: "prisma", ledger: ledger.info, taskSource: "database", note: noteForMode("prisma") }),
  };
}

/** Builds a runtime from the environment (Prisma when reachable, else local). */
export async function createGovernanceRuntime(env: NodeJS.ProcessEnv = process.env): Promise<GovernanceRuntime> {
  try {
    return (await createPrismaRuntime(env)) ?? createLocalGovernanceRuntime(env);
  } catch (error) {
    // The Prisma path can throw AFTER its connectivity probe succeeds (while
    // wiring the repositories) and the local builder can throw on a runtime
    // without a filesystem; either would reject the module-cached
    // `runtimePromise` and 500 every subsequent request until the Worker
    // restarts. Fall back to the local runtime, which is proven to work on
    // Cloudflare Workers (in-memory stores) and Node. The original error is
    // logged so a real construction failure stays observable.
    console.warn(
      `[governance] runtime construction failed; falling back to the local runtime: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return createLocalGovernanceRuntime(env);
  }
}

let runtimePromise: Promise<GovernanceRuntime> | null = null;
let injectedRuntime: GovernanceRuntime | null = null;

/** Test seam: force a runtime (pass `null` to restore environment discovery). */
export function setGovernanceRuntime(runtime: GovernanceRuntime | null): void {
  injectedRuntime = runtime;
  runtimePromise = null;
}

export async function resetGovernanceRuntime(): Promise<void> {
  if (runtimePromise) {
    try {
      const runtime = await runtimePromise;
      await runtime.ledger.list().catch(() => undefined);
    } catch {
      // Ignore: the runtime failed to build and has nothing to release.
    }
  }
  injectedRuntime = null;
  runtimePromise = null;
}

export async function getGovernanceRuntime(env: NodeJS.ProcessEnv = process.env): Promise<GovernanceRuntime> {
  if (injectedRuntime) return injectedRuntime;
  if (!runtimePromise) runtimePromise = createGovernanceRuntime(env);
  return runtimePromise;
}
