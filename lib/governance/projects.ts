// Project repository (Phase 7): the persistence boundary behind
// `/dashboard`, `/dashboard/projects/[id]`, and `GET/DELETE /api/projects/*`.
//
// Two implementations share one interface:
//
//   * Prisma (`createPrismaProjectRepository`) — authoritative when
//     PostgreSQL is reachable. Projects are queried by `ownerId`, so listing
//     is scoped to the signed-in user in the database itself. On any miss or
//     error it falls back to the local repository (with a warning): a task
//     analyzed while the database was down must still be reachable after the
//     database comes back — that fallback is what prevents the Phase 7
//     `TASK_NOT_FOUND` regression from resurfacing across store switches.
//
//   * Local (`createLocalProjectRepository`) — no-DB mode. Project metadata
//     lives in `.governance/projects.json` next to the analyzed-tasks file
//     (or in a process-global map when `GOVERNANCE_AUDIT_STORE=memory`, which
//     is what tests use); the tasks themselves live in the analyzed-task
//     registry (`taskRegistry.ts`). Projects that only exist as tasks in the
//     registry (pre-Phase-7 files) are synthesized on read.
//
// A `ProjectRecord` always carries its tasks plus derived summary fields
// (task count, highest risk tier, last-analyzed timestamp, display status)
// so the dashboard never has to re-derive them per render. The displayed
// status here is derived from task statuses; `serializeProject` re-derives
// it with the audit ledger's latest decision per task on top.

import {
  dirnamePath,
  joinPath,
  nodeExistsSync,
  nodeMkdirSync,
  nodeReadFileSync,
  nodeRenameSync,
  nodeWriteFileSync,
  safeCwd,
  safePid,
} from "../nodeBuiltins";
import type { PrismaLikeClient } from "../audit/prismaStore";
import type { AuditEntry } from "../audit/types";
import type { RiskLevel } from "../risk/types";
import {
  listAnalyzedGovernanceTasks,
  registerAnalyzedGovernanceTasks,
  removeAnalyzedTasksByProject,
  type StoredTaskDetail,
} from "./taskRegistry";
import { normalizeRiskDimensions, parseRiskDimensions } from "../risk/dimensions";
import { parseMitigations } from "./prismaTasks";

export interface ProjectOwnerRef {
  id: string;
  email: string;
  name?: string;
}

/**
 * Phase P1: analysis lifecycle, mirrored from `Project.analysisStatus`.
 *   PENDING  — draft, no completed analysis yet (the "Analyze" action applies)
 *   ANALYZED — analyzed once (`analyzedAt` set); never re-analyzed implicitly
 *   FAILED   — the last attempt failed; an explicit retry is allowed
 */
export type ProjectAnalysisStatus = "PENDING" | "ANALYZED" | "FAILED";

export interface ProjectRecord {
  id: string;
  ownerId: string;
  ownerEmail?: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  tasks: StoredTaskDetail[];
  taskCount: number;
  highestRiskLevel: RiskLevel | null;
  highestRiskScore: number;
  /** `updatedAt` of the project row / newest task, whichever is later. */
  lastAnalyzedAt: string;
  /** Phase P1: PENDING | ANALYZED | FAILED. */
  analysisStatus: ProjectAnalysisStatus;
  /** Phase P1: when the (single) analysis completed; `null` while PENDING/FAILED. */
  analyzedAt: string | null;
  /** Derived display status: EMPTY | ACTIVE | BLOCKED_APPROVAL | APPROVED | REJECTED. */
  status: string;
}

export interface UpsertProjectFromAnalysisInput {
  projectId: string;
  projectName: string;
  description: string;
  owner?: ProjectOwnerRef;
  tasks: readonly StoredTaskDetail[];
}

export interface GovernanceProjectRepository {
  readonly kind: "database" | "local-file" | "local-memory";
  /** Projects owned by `owner` only, newest first. */
  listForUser(owner: ProjectOwnerRef): Promise<ProjectRecord[]>;
  /** Unscoped read; callers enforce owner/role access before exposing it. */
  getById(projectId: string): Promise<ProjectRecord | null>;
  /** Owner-scoped read (`null` for another user's project). */
  getForUser(projectId: string, owner: ProjectOwnerRef): Promise<ProjectRecord | null>;
  /** Deletes the project + its tasks only when `owner` owns it. */
  deleteForUser(projectId: string, owner: ProjectOwnerRef): Promise<boolean>;
  /** Creates/updates the project and its tasks from one analysis run. */
  upsertFromAnalysis(input: UpsertProjectFromAnalysisInput): Promise<ProjectRecord>;
  /**
   * Phase P1: records a failed analysis attempt (`analysisStatus = FAILED`) so
   * the UI offers an explicit retry instead of silently re-running on load.
   * Optional so pre-P1 test doubles keep compiling; best-effort callers.
   */
  markAnalysisFailed?(projectId: string): Promise<void>;
}

const RISK_RANK: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
const RISK_LEVELS: readonly RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

function isRiskLevel(value: unknown): value is RiskLevel {
  return typeof value === "string" && (RISK_LEVELS as readonly string[]).includes(value);
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return new Date(0).toISOString();
}

function maxIso(values: readonly string[]): string {
  let best = "";
  for (const value of values) {
    if (value && (!best || value > best)) best = value;
  }
  return best || new Date(0).toISOString();
}

export function matchesOwner(ownerId: string, ownerEmail: string | undefined, owner: ProjectOwnerRef): boolean {
  if (ownerId && owner.id && ownerId === owner.id) return true;
  if (ownerEmail && owner.email) return ownerEmail.trim().toLowerCase() === owner.email.trim().toLowerCase();
  return false;
}

export function defaultTaskStatus(task: Pick<StoredTaskDetail, "riskLevel" | "status">): string {
  if (task.status) return task.status;
  return task.riskLevel === "HIGH" ? "BLOCKED_APPROVAL" : "PENDING";
}

function deriveStatus(tasks: readonly StoredTaskDetail[], latestByTask?: ReadonlyMap<string, AuditEntry>): string {
  if (tasks.length === 0) return "EMPTY";
  let sawApproved = false;
  let sawBlocked = false;
  for (const task of tasks) {
    const decision = latestByTask?.get(task.id)?.decision;
    const status = decision ?? defaultTaskStatus(task);
    if (status === "REJECTED") return "REJECTED";
    if (status === "APPROVED") sawApproved = true;
    else if (task.riskLevel === "HIGH") sawBlocked = true;
  }
  if (sawBlocked) return "BLOCKED_APPROVAL";
  if (sawApproved) return "APPROVED";
  return "ACTIVE";
}

function highestOf(tasks: readonly StoredTaskDetail[]): { level: RiskLevel | null; score: number } {
  let level: RiskLevel | null = null;
  let score = 0;
  for (const task of tasks) {
    if (!level || RISK_RANK[task.riskLevel] > RISK_RANK[level]) level = task.riskLevel;
    if (task.riskScore > score) score = task.riskScore;
  }
  return { level, score };
}

interface ProjectMetaInput {
  id: string;
  ownerId: string;
  ownerEmail?: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  analysisStatus?: ProjectAnalysisStatus;
  analyzedAt?: string | null;
}

/**
 * A project with tasks but no recorded analysis state predates Phase P1: it was
 * analyzed by definition, so it must not be offered as a re-analyzable draft.
 */
function resolveAnalysisMeta(meta: ProjectMetaInput, tasks: readonly StoredTaskDetail[]): {
  analysisStatus: ProjectAnalysisStatus;
  analyzedAt: string | null;
} {
  const explicit = isAnalysisStatus(meta.analysisStatus) ? meta.analysisStatus : undefined;
  const explicitAnalyzedAt = typeof meta.analyzedAt === "string" && meta.analyzedAt ? meta.analyzedAt : null;
  if (explicit === "ANALYZED") return { analysisStatus: "ANALYZED", analyzedAt: explicitAnalyzedAt ?? meta.updatedAt };
  if (explicit === "FAILED") return { analysisStatus: "FAILED", analyzedAt: explicitAnalyzedAt };
  if (explicit === "PENDING") {
    // A pending row that nonetheless has tasks is a legacy record: treat it as analyzed.
    if (tasks.length === 0) return { analysisStatus: "PENDING", analyzedAt: explicitAnalyzedAt };
    return { analysisStatus: "ANALYZED", analyzedAt: explicitAnalyzedAt ?? meta.updatedAt };
  }
  if (tasks.length > 0) return { analysisStatus: "ANALYZED", analyzedAt: explicitAnalyzedAt ?? meta.updatedAt };
  return { analysisStatus: "PENDING", analyzedAt: explicitAnalyzedAt };
}

function buildRecord(meta: ProjectMetaInput, tasks: readonly StoredTaskDetail[]): ProjectRecord {
  const highest = highestOf(tasks);
  const taskTimes = tasks.flatMap((task) => [task.updatedAt, task.createdAt].filter((v): v is string => Boolean(v)));
  const analysis = resolveAnalysisMeta(meta, tasks);
  return {
    // Any `analysisStatus` / `analyzedAt` carried by the meta is overridden by
    // the resolved lifecycle values below.
    ...meta,
    tasks: tasks.map((task) => ({
      ...task,
      recommendedMitigations: [...task.recommendedMitigations],
      // Read-time back-fill: tasks persisted before the pipeline normalized
      // all-zero dimensions (an LLM that copied the schema example's `0`
      // placeholders) would render empty "Risk breakdown" bars. Derive
      // non-zero dimensions from the stored risk score + category so existing
      // projects display filled bars without a re-analysis. Non-zero stored
      // dimensions are preserved unchanged.
      riskDimensions: normalizeRiskDimensions(task.riskDimensions, task.riskScore, {
        category: task.category,
        domain: task.domain,
      }) ?? task.riskDimensions,
    })),
    taskCount: tasks.length,
    highestRiskLevel: highest.level,
    highestRiskScore: highest.score,
    lastAnalyzedAt: maxIso([meta.updatedAt, ...taskTimes]),
    analysisStatus: analysis.analysisStatus,
    analyzedAt: analysis.analyzedAt,
    status: deriveStatus(tasks),
  };
}

const ANALYSIS_STATUSES: readonly ProjectAnalysisStatus[] = ["PENDING", "ANALYZED", "FAILED"];

export function isAnalysisStatus(value: unknown): value is ProjectAnalysisStatus {
  return typeof value === "string" && (ANALYSIS_STATUSES as readonly string[]).includes(value);
}

/** True when the project already carries a completed analysis (never auto re-run). */
export function isAnalyzed(record: Pick<ProjectRecord, "analysisStatus" | "analyzedAt">): boolean {
  return record.analysisStatus === "ANALYZED";
}

function sortByUpdatedDesc(records: ProjectRecord[]): ProjectRecord[] {
  return [...records].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

// ---------------------------------------------------------------------------
// Local repository (`.governance/projects.json` + analyzed-task registry)
// ---------------------------------------------------------------------------

export function localProjectsFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  const storeMode = (env.GOVERNANCE_AUDIT_STORE ?? "file").trim().toLowerCase();
  if (storeMode === "memory") return null;
  if (env.GOVERNANCE_PROJECTS_PATH?.trim()) return env.GOVERNANCE_PROJECTS_PATH.trim();
  if (env.GOVERNANCE_ANALYZED_TASKS_PATH?.trim()) {
    return joinPath(dirnamePath(env.GOVERNANCE_ANALYZED_TASKS_PATH.trim()), "projects.json");
  }
  if (env.GOVERNANCE_AUDIT_LEDGER_PATH?.trim()) {
    return joinPath(dirnamePath(env.GOVERNANCE_AUDIT_LEDGER_PATH.trim()), "projects.json");
  }
  return joinPath(safeCwd(), ".governance", "projects.json");
}

interface LocalProjectMeta {
  id: string;
  ownerId: string;
  ownerEmail?: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  /** Phase P1: analysis lifecycle (absent in pre-P1 projects.json files). */
  analysisStatus?: ProjectAnalysisStatus;
  analyzedAt?: string | null;
}

const GLOBAL_PROJECTS_KEY = "__raad_local_projects__";
type ProjectsGlobal = typeof globalThis & { [GLOBAL_PROJECTS_KEY]?: Map<string, LocalProjectMeta> };

function getMemoryProjects(): Map<string, LocalProjectMeta> {
  const g = globalThis as ProjectsGlobal;
  if (!g[GLOBAL_PROJECTS_KEY]) g[GLOBAL_PROJECTS_KEY] = new Map<string, LocalProjectMeta>();
  return g[GLOBAL_PROJECTS_KEY];
}

/** Test seam: empties the in-memory local project store (memory mode). */
export function clearLocalProjectsForTests(): void {
  getMemoryProjects().clear();
}

export function createLocalProjectRepository(options: { env?: NodeJS.ProcessEnv } = {}): GovernanceProjectRepository {
  const env = options.env ?? process.env;
  const filePath = localProjectsFilePath(env);
  const kind = filePath ? "local-file" : "local-memory";

  function readMetas(): LocalProjectMeta[] {
    if (!filePath) return [...getMemoryProjects().values()].map((meta) => ({ ...meta }));
    let exists = false;
    try {
      exists = nodeExistsSync(filePath);
    } catch {
      return []; // Filesystem unavailable (e.g. Cloudflare Workers): no local metas.
    }
    if (!exists) return [];
    try {
      const parsed: unknown = JSON.parse(nodeReadFileSync(filePath));
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { projects?: unknown }).projects)
          ? ((parsed as { projects: unknown[] }).projects)
          : [];
      const metas: LocalProjectMeta[] = [];
      for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const candidate = raw as Partial<LocalProjectMeta>;
        if (typeof candidate.id !== "string" || typeof candidate.name !== "string") continue;
        metas.push({
          id: candidate.id,
          ownerId: typeof candidate.ownerId === "string" ? candidate.ownerId : "anonymous",
          ...(typeof candidate.ownerEmail === "string" ? { ownerEmail: candidate.ownerEmail } : {}),
          name: candidate.name,
          description: typeof candidate.description === "string" ? candidate.description : null,
          createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : new Date(0).toISOString(),
          updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : new Date(0).toISOString(),
          ...(isAnalysisStatus(candidate.analysisStatus) ? { analysisStatus: candidate.analysisStatus } : {}),
          ...(typeof candidate.analyzedAt === "string" ? { analyzedAt: candidate.analyzedAt } : {}),
        });
      }
      return metas;
    } catch {
      return [];
    }
  }

  function writeMetas(metas: readonly LocalProjectMeta[]): void {
    if (!filePath) {
      const map = getMemoryProjects();
      map.clear();
      for (const meta of metas) map.set(meta.id, { ...meta });
      return;
    }
    try {
      nodeMkdirSync(dirnamePath(filePath));
      const tmpPath = `${filePath}.${safePid()}.tmp`;
      nodeWriteFileSync(tmpPath, `${JSON.stringify({ version: 1, projects: metas }, null, 2)}\n`);
      nodeRenameSync(tmpPath, filePath);
    } catch {
      // Filesystem unavailable/read-only (e.g. Cloudflare Workers): keep the metas in
      // the in-memory map so local mode stays functional per-process. The
      // database (lib/prisma.ts) remains the production store.
      const map = getMemoryProjects();
      map.clear();
      for (const meta of metas) map.set(meta.id, { ...meta });
    }
  }

  function allRecords(): ProjectRecord[] {
    const metas = new Map(readMetas().map((meta) => [meta.id, meta]));
    const tasks = listAnalyzedGovernanceTasks(env);
    const byProject = new Map<string, StoredTaskDetail[]>();
    for (const task of tasks) {
      const projectId = task.projectId ?? "legacy-project";
      const group = byProject.get(projectId) ?? [];
      group.push(task);
      byProject.set(projectId, group);
    }
    // Synthesize metadata for projects that exist only as registry tasks
    // (files written before Phase 7 had no projects.json).
    for (const [projectId, group] of byProject) {
      if (metas.has(projectId)) continue;
      const first = group[0];
      const times = group.flatMap((task) => [task.createdAt, task.updatedAt].filter((v): v is string => Boolean(v)));
      metas.set(projectId, {
        id: projectId,
        ownerId: first?.ownerId ?? "anonymous",
        ...(first?.ownerEmail ? { ownerEmail: first.ownerEmail } : {}),
        name: projectId,
        description: null,
        createdAt: times.length > 0 ? [...times].sort()[0] : new Date(0).toISOString(),
        updatedAt: maxIso(times),
        // A project that only exists as registry tasks was analyzed by definition.
        analysisStatus: "ANALYZED",
        analyzedAt: maxIso(times),
      });
    }
    const records: ProjectRecord[] = [];
    for (const meta of metas.values()) {
      records.push(buildRecord(meta, byProject.get(meta.id) ?? []));
    }
    return sortByUpdatedDesc(records);
  }

  const repository: GovernanceProjectRepository = {
    kind,

    async listForUser(owner) {
      return allRecords().filter((record) => matchesOwner(record.ownerId, record.ownerEmail, owner));
    },

    async getById(projectId) {
      return allRecords().find((record) => record.id === projectId) ?? null;
    },

    async getForUser(projectId, owner) {
      const record = await repository.getById(projectId);
      if (!record || !matchesOwner(record.ownerId, record.ownerEmail, owner)) return null;
      return record;
    },

    async deleteForUser(projectId, owner) {
      const record = await repository.getById(projectId);
      if (!record || !matchesOwner(record.ownerId, record.ownerEmail, owner)) return false;
      writeMetas(readMetas().filter((meta) => meta.id !== projectId));
      removeAnalyzedTasksByProject(projectId, env);
      return true;
    },

    async upsertFromAnalysis(input) {
      const now = new Date().toISOString();
      const existing = readMetas().find((meta) => meta.id === input.projectId);
      const ownerId = input.owner?.id ?? existing?.ownerId ?? input.tasks[0]?.ownerId ?? "anonymous";
      const ownerEmail = input.owner?.email ?? existing?.ownerEmail ?? input.tasks[0]?.ownerEmail;
      const tasksWithOwner = input.tasks.map((task) => ({
        ...task,
        ownerId: task.ownerId ?? ownerId,
        ownerEmail: task.ownerEmail ?? ownerEmail,
        createdAt: task.createdAt ?? now,
        updatedAt: now,
      }));
      registerAnalyzedGovernanceTasks(tasksWithOwner, env);
      const meta: LocalProjectMeta = {
        id: input.projectId,
        ownerId,
        ...(ownerEmail ? { ownerEmail } : {}),
        name: input.projectName,
        description: input.description,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        // Phase P1: one successful analysis marks the project ANALYZED and
        // stamps `analyzedAt`; later requests serve the stored result instead
        // of re-running the engine.
        analysisStatus: "ANALYZED",
        analyzedAt: now,
      };
      const metas = readMetas().filter((candidate) => candidate.id !== meta.id);
      metas.push(meta);
      writeMetas(metas);
      return buildRecord(meta, tasksWithOwner);
    },

    async markAnalysisFailed(projectId) {
      const metas = readMetas();
      const existing = metas.find((candidate) => candidate.id === projectId);
      if (!existing) return; // A first-ever attempt has nothing persisted to flag.
      writeMetas(
        metas.map((candidate) =>
          candidate.id === projectId
            ? { ...candidate, analysisStatus: "FAILED" as const, updatedAt: new Date().toISOString() }
            : candidate,
        ),
      );
    },
  };

  return repository;
}

// ---------------------------------------------------------------------------
// Prisma repository (PostgreSQL) with local fallback
// ---------------------------------------------------------------------------

interface PrismaProjectRow {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  ownerId?: unknown;
  owner?: { id?: unknown; email?: unknown } | null;
  components?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  /** Phase P1 columns (absent on pre-P1 rows / fake clients). */
  analysisStatus?: unknown;
  analyzedAt?: unknown;
}

interface PrismaTaskRowShape {
  id?: unknown;
  projectId?: unknown;
  title?: unknown;
  category?: unknown;
  riskLevel?: unknown;
  riskScore?: unknown;
  status?: unknown;
  dimensions?: unknown;
  reasoning?: unknown;
  failureModes?: unknown;
  mitigations?: unknown;
  createdAt?: unknown;
}

function mapPrismaTaskRow(row: PrismaTaskRowShape, fallbackProjectId: string): StoredTaskDetail | null {
  if (typeof row.id !== "string" || typeof row.title !== "string") return null;
  const title = row.title;
  return {
    id: row.id,
    projectId: typeof row.projectId === "string" ? row.projectId : fallbackProjectId,
    title,
    prompt: title,
    riskLevel: isRiskLevel(row.riskLevel) ? row.riskLevel : "HIGH",
    riskScore: typeof row.riskScore === "number" ? row.riskScore : 0,
    recommendedMitigations: parseMitigations(row.mitigations),
    source: "database",
    ...(typeof row.category === "string" ? { category: row.category as StoredTaskDetail["category"] } : {}),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
    ...(typeof row.reasoning === "string" ? { whyRisky: row.reasoning } : {}),
    ...(typeof row.failureModes === "string" ? { whatCouldGoWrong: row.failureModes } : {}),
    // Phase P4: parse the JSON column defensively — Prisma/Neon hand back an
    // object, but a JSON *string* must render the dimension bars too.
    ...(() => {
      const dimensions = parseRiskDimensions(row.dimensions);
      return dimensions ? { riskDimensions: dimensions } : {};
    })(),
    ...(row.createdAt !== undefined ? { createdAt: toIsoString(row.createdAt) } : {}),
  };
}

export function createPrismaProjectRepository(
  client: PrismaLikeClient,
  options: { fallback?: GovernanceProjectRepository; env?: NodeJS.ProcessEnv } = {},
): GovernanceProjectRepository {
  const fallback = options.fallback;

  async function tasksForProject(projectId: string, included: unknown): Promise<StoredTaskDetail[]> {
    if (Array.isArray(included)) {
      return included
        .map((row) => mapPrismaTaskRow(row as PrismaTaskRowShape, projectId))
        .filter((task): task is StoredTaskDetail => task !== null);
    }
    if (client.taskComponent.findMany) {
      const rows = await client.taskComponent.findMany({ where: { projectId } });
      return (rows as PrismaTaskRowShape[])
        .map((row) => mapPrismaTaskRow(row, projectId))
        .filter((task): task is StoredTaskDetail => task !== null);
    }
    return [];
  }

  async function recordFromRow(row: PrismaProjectRow): Promise<ProjectRecord | null> {
    if (typeof row.id !== "string" || typeof row.name !== "string") return null;
    const tasks = await tasksForProject(row.id, row.components).catch(() => [] as StoredTaskDetail[]);
    const ownerId = typeof row.ownerId === "string" ? row.ownerId : typeof row.owner?.id === "string" ? row.owner.id : "";
    return buildRecord(
      {
        id: row.id,
        ownerId,
        ...(typeof row.owner?.email === "string" ? { ownerEmail: row.owner.email } : {}),
        name: row.name,
        description: typeof row.description === "string" ? row.description : null,
        createdAt: toIsoString(row.createdAt),
        updatedAt: toIsoString(row.updatedAt),
        ...(isAnalysisStatus(row.analysisStatus) ? { analysisStatus: row.analysisStatus } : {}),
        ...(row.analyzedAt ? { analyzedAt: toIsoString(row.analyzedAt) } : {}),
      },
      tasks,
    );
  }

  const repository: GovernanceProjectRepository = {
    kind: "database",

    async listForUser(owner) {
      const merged = new Map<string, ProjectRecord>();
      try {
        if (!client.project?.findMany) throw new Error("Prisma project delegate is unavailable (client not generated).");
        const byOwnerId = (await client.project.findMany({
          where: { ownerId: owner.id },
          include: { components: true },
          orderBy: { updatedAt: "desc" },
        })) as PrismaProjectRow[];
        for (const row of byOwnerId) {
          const record = await recordFromRow(row);
          if (record) merged.set(record.id, record);
        }
        if (merged.size === 0 && owner.email) {
          // Session ids are the DB user id in real deployments; this covers
          // rows written under a different-but-equivalent owner reference.
          try {
            const byEmail = (await client.project.findMany({
              where: { owner: { email: owner.email } },
              include: { components: true },
              orderBy: { updatedAt: "desc" },
            })) as PrismaProjectRow[];
            for (const row of byEmail) {
              if (typeof row.ownerId === "string" && row.ownerId === owner.id) continue;
              const record = await recordFromRow(row);
              if (record && matchesOwner(record.ownerId, record.ownerEmail, owner)) merged.set(record.id, record);
            }
          } catch {
            // Relation-filter query unsupported by this client: ownerId query already ran.
          }
        }
      } catch (error) {
        console.warn(
          `[projects] Prisma listForUser failed; falling back to the local project store: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (fallback) {
        const local = await fallback.listForUser(owner).catch(() => [] as ProjectRecord[]);
        for (const record of local) {
          if (!merged.has(record.id)) merged.set(record.id, record);
        }
      }
      return sortByUpdatedDesc([...merged.values()]);
    },

    async getById(projectId) {
      try {
        if (!client.project?.findUnique) throw new Error("Prisma project delegate is unavailable (client not generated).");
        const row = (await client.project.findUnique({
          where: { id: projectId },
          include: { components: true },
        })) as PrismaProjectRow | null;
        if (row) {
          const record = await recordFromRow(row);
          if (record) return record;
        }
      } catch (error) {
        console.warn(
          `[projects] Prisma getById(${projectId}) failed; trying the local fallback: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (fallback) {
        const local = await fallback.getById(projectId).catch(() => null);
        if (local) {
          console.warn(
            `[projects] project "${projectId}" not found in the database; using the local project store (defensive fallback).`,
          );
          return local;
        }
      }
      return null;
    },

    async getForUser(projectId, owner) {
      const record = await repository.getById(projectId);
      if (!record || !matchesOwner(record.ownerId, record.ownerEmail, owner)) return null;
      return record;
    },

    async deleteForUser(projectId, owner) {
      // Prefer deleting the database row when one exists.
      try {
        if (client.project?.findUnique && client.project?.delete) {
          const row = (await client.project.findUnique({ where: { id: projectId } })) as PrismaProjectRow | null;
          if (row) {
            const rowOwnerEmail = typeof row.owner?.email === "string" ? row.owner.email : undefined;
            const rowOwnerId = typeof row.ownerId === "string" ? row.ownerId : "";
            if (!matchesOwner(rowOwnerId, rowOwnerEmail, owner)) return false;
            await client.project.delete({ where: { id: projectId } });
            if (fallback) await fallback.deleteForUser(projectId, owner).catch(() => false);
            return true;
          }
        }
      } catch (error) {
        console.warn(
          `[projects] Prisma delete(${projectId}) failed; trying the local fallback: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return fallback ? fallback.deleteForUser(projectId, owner) : false;
    },

    async upsertFromAnalysis(input) {
      if (!input.owner?.id) {
        throw new Error(
          "Cannot persist an analyzed project to the database without an owner: sign in is required in database mode.",
        );
      }
      if (!client.project?.upsert || !client.taskComponent.upsert) {
        throw new Error("Prisma delegates for Project/TaskComponent are unavailable (client not generated).");
      }
      const analyzedAt = new Date();
      await client.project.upsert({
        where: { id: input.projectId },
        update: {
          name: input.projectName,
          description: input.description,
          analysisStatus: "ANALYZED",
          analyzedAt,
        },
        create: {
          id: input.projectId,
          name: input.projectName,
          description: input.description,
          ownerId: input.owner.id,
          analysisStatus: "ANALYZED",
          analyzedAt,
        },
      });
      for (const task of input.tasks) {
        const status = task.status ?? (task.riskLevel === "HIGH" ? "BLOCKED_APPROVAL" : "PENDING");
        const data = {
          projectId: input.projectId,
          title: task.title,
          category: task.category ?? task.domain ?? "GENERAL",
          riskLevel: task.riskLevel,
          riskScore: Math.round(task.riskScore),
          status,
          dimensions: task.riskDimensions ?? undefined,
          reasoning: task.whyRisky ?? undefined,
          failureModes: task.whatCouldGoWrong ?? undefined,
          mitigations: JSON.stringify(task.recommendedMitigations ?? []),
        };
        await client.taskComponent.upsert({
          where: { id: task.id },
          update: data,
          create: { id: task.id, ...data },
        });
      }
      const saved = await repository.getById(input.projectId);
      if (saved) return saved;
      const now = new Date().toISOString();
      return buildRecord(
        {
          id: input.projectId,
          ownerId: input.owner.id,
          ...(input.owner.email ? { ownerEmail: input.owner.email } : {}),
          name: input.projectName,
          description: input.description,
          createdAt: now,
          updatedAt: now,
          analysisStatus: "ANALYZED",
          analyzedAt: now,
        },
        [...input.tasks],
      );
    },

    async markAnalysisFailed(projectId) {
      try {
        if (!client.project?.update) return;
        await client.project.update({
          where: { id: projectId },
          data: { analysisStatus: "FAILED" },
        });
      } catch (error) {
        console.warn(
          `[projects] could not mark project "${projectId}" as FAILED: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  };

  return repository;
}

// ---------------------------------------------------------------------------
// Serialization with audit-ledger decisions (dashboard / API responses)
// ---------------------------------------------------------------------------

export interface ProjectTaskView extends StoredTaskDetail {
  /** Persisted status, or the ledger decision when one exists. */
  displayStatus: string;
  approvedByHuman: boolean;
  latestDecision?: "APPROVED" | "REJECTED";
  latestEntryId?: string;
  latestEntryHash?: string;
}

export interface ProjectApiShape extends Omit<ProjectRecord, "tasks" | "status"> {
  tasks: ProjectTaskView[];
  status: string;
}

/**
 * Overlays the ledger's latest decision per task onto a project record.
 * The ledger is the source of truth for approval state; the task's stored
 * status is only the fallback when no decision exists yet.
 */
export function serializeProject(record: ProjectRecord, entries: readonly AuditEntry[] = []): ProjectApiShape {
  const latestByTask = new Map<string, AuditEntry>();
  for (const entry of entries) latestByTask.set(entry.taskId, entry);

  const tasks: ProjectTaskView[] = record.tasks.map((task) => {
    const latest = latestByTask.get(task.id);
    return {
      ...task,
      displayStatus: latest?.decision ?? defaultTaskStatus(task),
      approvedByHuman: latest?.decision === "APPROVED",
      ...(latest
        ? { latestDecision: latest.decision, latestEntryId: latest.id, latestEntryHash: latest.entryHash }
        : {}),
    };
  });

  return {
    ...record,
    tasks,
    taskCount: tasks.length,
    status: deriveStatus(tasks, latestByTask),
  };
}
