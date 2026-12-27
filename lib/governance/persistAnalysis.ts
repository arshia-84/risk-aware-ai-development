// Persistence bridge for `POST /api/projects/analyze` (Phase 7 rewrite).
//
// Root cause of the old `TASK_NOT_FOUND` bug: the previous implementation
// upserted the `Project` with a hard-coded `ownerId: "system-owner"`, which
// violates the `Project.ownerId -> User.id` foreign key in a real database.
// The write threw, the catch block silently fell back to the in-memory
// registry, and every later Prisma-mode lookup (`findTask`) missed —
// surfacing as 404 `TASK_NOT_FOUND` on handoff/approve even though analysis
// had returned 200.
//
// The fixed contract:
//
//   * Database mode (`DATABASE_URL` set, or a Prisma governance runtime):
//     the analysis MUST persist a `Project` + `TaskComponent` rows owned by
//     the logged-in user (`input.owner`). Any failure — no owner, no Prisma
//     client, database unavailable, write error — throws `PersistenceError`
//     and the request fails loudly. There is deliberately NO silent fallback
//     to the local registry here.
//   * Local mode (no `DATABASE_URL`): tasks are registered in the analyzed
//     task registry and the project metadata in `.governance/projects.json`,
//     both under the signed-in owner when a session exists, so the data
//     survives restarts (see `taskRegistry.loadAnalyzedTasksFromDisk`).
//
// After a successful database write the tasks are also mirrored into the
// local registry (best-effort, warned on failure) purely as a defensive
// fallback copy: `findTask` consults it only when the database has no row.

import { randomHex } from "../crypto/randomHex";
import type { PrismaLikeClient } from "../audit/prismaStore";
import type { AnalyzedComponent } from "../risk/types";
import { registerAnalyzedGovernanceTasks, type StoredTaskDetail } from "./taskRegistry";
import {
  createLocalProjectRepository,
  createPrismaProjectRepository,
  type GovernanceProjectRepository,
  type ProjectOwnerRef,
} from "./projects";
import { rebuildGovernanceRuntime, type GovernanceRuntime } from "./runtime";

export interface PersistAnalysisInput {
  projectId?: string;
  projectName?: string;
  prompt: string;
  components: readonly AnalyzedComponent[];
  /** The logged-in user the new project is owned by (required in DB mode). */
  owner?: ProjectOwnerRef;
}

export interface PersistAnalysisOutcome {
  projectId: string;
  persisted: "database" | "local-registry" | "none";
}

/** Loud persistence failure: mapped onto the analyze response by the route. */
export class PersistenceError extends Error {
  readonly status: 401 | 500;
  readonly code: "AUTH_REQUIRED" | "PERSISTENCE_FAILED";

  constructor(status: 401 | 500, code: PersistenceError["code"], message: string) {
    super(message);
    this.name = "PersistenceError";
    this.status = status;
    this.code = code;
  }
}

let projectCounter = 0;

export function generateProjectId(now: Date = new Date()): string {
  projectCounter = (projectCounter + 1) % 0xffff;
  return `proj_${now.getTime().toString(36)}${projectCounter.toString(36).padStart(3, "0")}${randomHex(4)}`;
}

export function isDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DATABASE_URL?.trim());
}

export function toStoredTaskDetail(
  component: AnalyzedComponent,
  projectId: string,
  prompt: string,
  source: "database" | "local-registry",
  owner?: ProjectOwnerRef,
): StoredTaskDetail {
  const mitigations =
    component.recommendedMitigations && component.recommendedMitigations.length > 0
      ? [...component.recommendedMitigations]
      : ["Input validation & boundary enforcement", "Security review & test verification"];
  const now = new Date().toISOString();

  return {
    id: component.id,
    projectId,
    title: component.title,
    prompt: `${prompt.trim()} — ${component.recommendedAction}`,
    riskLevel: component.riskLevel,
    riskScore: component.riskScore,
    recommendedMitigations: mitigations,
    source,
    status: component.riskLevel === "HIGH" ? "BLOCKED_APPROVAL" : "PENDING",
    ...(owner ? { ownerId: owner.id, ownerEmail: owner.email } : {}),
    createdAt: now,
    updatedAt: now,
    domain: component.domain,
    category: component.category,
    whyRisky: component.whyRisky,
    whatCouldGoWrong: component.whatCouldGoWrong,
    blastRadius: component.blastRadius,
    blastRadiusScore: component.blastRadiusScore,
    affectedLayers: [...component.affectedLayers],
    riskDimensions: { ...component.riskDimensions },
    recommendedAction: component.recommendedAction,
    potentialConsequences: component.potentialConsequences ? [...component.potentialConsequences] : undefined,
    ...(component.description ? { description: component.description } : {}),
    ...(component.acceptanceCriteria ? { acceptanceCriteria: [...component.acceptanceCriteria] } : {}),
  };
}

function prismaClientFromRuntime(runtime: GovernanceRuntime | null): PrismaLikeClient | null {
  if (!runtime) return null;
  const candidate = (runtime.tasks as unknown as { prismaClient?: PrismaLikeClient }).prismaClient;
  return candidate ?? null;
}

export async function persistAnalyzedProject(
  runtime: GovernanceRuntime | null,
  input: PersistAnalysisInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PersistAnalysisOutcome> {
  const owner = input.owner;
  // No explicit project id always means a fresh project per analysis (the
  // `/dashboard/new` flow); there is no shared/global fallback project.
  const projectId = input.projectId?.trim() || generateProjectId();
  const projectName = input.projectName?.trim() || "Risk-Aware Project";
  const databaseMode = runtime?.mode === "prisma" || isDatabaseConfigured(env);

  if (databaseMode) {
    if (!owner?.id) {
      throw new PersistenceError(
        401,
        "AUTH_REQUIRED",
        "Database mode requires a signed-in user: analyzed projects are persisted under the logged-in owner's id. Sign in and retry the analysis.",
      );
    }
    if (runtime?.mode !== "prisma") {
      // The cached runtime is the local fallback (the Prisma reachability probe
      // failed on a cold start, most likely a probe timeout before the Neon
      // WebSocket/TLS handshake completed). A cold-start timeout must not
      // permanently doom every analysis: retry the probe once. If the Worker
      // has warmed up (or the database has recovered) the Prisma runtime is
      // restored and cached for all later requests. If it still fails, refuse
      // to silently fall back to the local registry — an analysis persisted
      // only in-memory on Workers is lost when the isolate recycles.
      const retried = await rebuildGovernanceRuntime(env);
      if (retried.mode === "prisma") {
        runtime = retried;
      } else {
        throw new PersistenceError(
          500,
          "PERSISTENCE_FAILED",
          "DATABASE_URL is configured but PostgreSQL/Prisma is unavailable (the reachability probe failed after a retry), so the analysis cannot be persisted to the database. Refusing to silently fall back to the local registry in database mode — start the database, or unset DATABASE_URL to run with the local file store.",
        );
      }
    }

    const storedTasks = input.components.map((component) =>
      toStoredTaskDetail(component, projectId, input.prompt, "database", owner),
    );

    let repository: GovernanceProjectRepository;
    if (runtime.projects) {
      repository = runtime.projects;
    } else {
      const client = prismaClientFromRuntime(runtime);
      if (!client) {
        throw new PersistenceError(
          500,
          "PERSISTENCE_FAILED",
          "Database mode is active but no Prisma client is available (was `prisma generate` run?), so the analysis cannot be persisted. Refusing to fall back to the local registry.",
        );
      }
      repository = createPrismaProjectRepository(client, {
        fallback: createLocalProjectRepository({ env }),
        env,
      });
    }

    try {
      await repository.upsertFromAnalysis({
        projectId,
        projectName,
        description: input.prompt,
        owner,
        tasks: storedTasks,
      });
    } catch (error) {
      throw new PersistenceError(
        500,
        "PERSISTENCE_FAILED",
        `Failed to persist the analyzed project to the database: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Defensive mirror only AFTER the authoritative write succeeded.
    try {
      registerAnalyzedGovernanceTasks(storedTasks, env);
    } catch (error) {
      console.warn(
        `[persist] database write succeeded but mirroring tasks to the local registry failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return { projectId, persisted: "database" };
  }

  // Local mode: registry + projects.json, owned by the session user when known.
  const storedTasks = input.components.map((component) =>
    toStoredTaskDetail(component, projectId, input.prompt, "local-registry", owner),
  );
  const repository = runtime?.projects ?? createLocalProjectRepository({ env });
  // A runtime injected with a Prisma-mode project repository but a local task
  // mode (test doubles) must still write locally; the mode check above has
  // already excluded real Prisma runtimes, so prefer the local repository
  // whenever the injected one is not a local kind.
  const localRepository =
    repository.kind === "database" ? createLocalProjectRepository({ env }) : repository;
  await localRepository.upsertFromAnalysis({
    projectId,
    projectName,
    description: input.prompt,
    owner,
    tasks: storedTasks,
  });
  return { projectId, persisted: "local-registry" };
}
