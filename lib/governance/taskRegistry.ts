// Server-side analyzed-task registry (replaces the old static demo catalog).
//
// Analyzed tasks are kept on `globalThis` (shared across Next.js route chunks)
// and persisted best-effort to `.governance/analyzed-tasks.json` when
// `GOVERNANCE_AUDIT_STORE !== "memory"`. The registry is hydrated from that
// JSON file at server startup (`loadAnalyzedTasksFromDisk`, called by
// `createGovernanceRuntime`) and lazily on first lookup, so a process restart
// in no-DB mode does not lose previously analyzed tasks.
//
// There is deliberately NO built-in/demo task data any more: the only tasks
// this registry knows about are tasks a real analysis produced (or a test
// fixture registered explicitly).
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
import type { ComponentCategory, RiskDimensions, RiskLevel } from "../risk/types";
import type { GovernanceTask } from "./tasks";

export interface StoredTaskDetail extends GovernanceTask {
  /** Phase 7: owning user of the project this task was analyzed under. */
  ownerId?: string;
  ownerEmail?: string;
  /** Phase 7: persisted task status (PENDING, BLOCKED_APPROVAL, APPROVED, …). */
  status?: string;
  createdAt?: string;
  updatedAt?: string;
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
  /** LLM-authored description / acceptance criteria from decomposition. */
  description?: string;
  acceptanceCriteria?: string[];
  /**
   * Phase P1: cached governance-signed handoff prompt. Generated once (first
   * request) and served from here afterwards; `handoffGeneratedAt` is the ISO
   * timestamp of that generation. Never regenerated implicitly.
   */
  handoffPrompt?: string;
  handoffGeneratedAt?: string;
}


/** Fallback project id for legacy registry rows written without one. */
const LEGACY_PROJECT_ID = "legacy-project";

const GLOBAL_REGISTRY_KEY = "__raad_analyzed_task_registry__";
const MAX_REGISTERED_TASKS = 250;

type RegistryGlobal = typeof globalThis & {
  [GLOBAL_REGISTRY_KEY]?: Map<string, StoredTaskDetail>;
};

function getRegistryMap(): Map<string, StoredTaskDetail> {
  const g = globalThis as RegistryGlobal;
  if (!g[GLOBAL_REGISTRY_KEY]) {
    g[GLOBAL_REGISTRY_KEY] = new Map<string, StoredTaskDetail>();
  }
  return g[GLOBAL_REGISTRY_KEY];
}

function analyzedTasksFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  const storeMode = (env.GOVERNANCE_AUDIT_STORE ?? "file").trim().toLowerCase();
  if (storeMode === "memory") return null;
  if (env.GOVERNANCE_ANALYZED_TASKS_PATH?.trim()) return env.GOVERNANCE_ANALYZED_TASKS_PATH.trim();
  if (env.GOVERNANCE_AUDIT_LEDGER_PATH?.trim()) {
    return joinPath(dirnamePath(env.GOVERNANCE_AUDIT_LEDGER_PATH.trim()), "analyzed-tasks.json");
  }
  return joinPath(safeCwd(), ".governance", "analyzed-tasks.json");
}

let loadedFromDiskForPath: string | null = null;

function ensureLoadedFromDisk(env: NodeJS.ProcessEnv = process.env): void {
  const filePath = analyzedTasksFilePath(env);
  if (!filePath || loadedFromDiskForPath === filePath) return;
  loadedFromDiskForPath = filePath;
  let exists = false;
  try {
    exists = nodeExistsSync(filePath);
  } catch {
    return; // Filesystem unavailable (e.g. Cloudflare Workers): registry stays in-memory.
  }
  if (!exists) return;
  try {
    const parsed: unknown = JSON.parse(nodeReadFileSync(filePath));
    if (!Array.isArray(parsed)) return;
    const map = getRegistryMap();
    for (const raw of parsed) {
      if (!raw || typeof raw !== "object") continue;
      const candidate = raw as Partial<StoredTaskDetail>;
      if (typeof candidate.id !== "string" || typeof candidate.title !== "string") continue;
      if (typeof candidate.riskLevel !== "string") continue;
      map.set(candidate.id, {
        id: candidate.id,
        projectId: typeof candidate.projectId === "string" ? candidate.projectId : LEGACY_PROJECT_ID,
        title: candidate.title,
        prompt: typeof candidate.prompt === "string" ? candidate.prompt : candidate.title,
        riskLevel: candidate.riskLevel as RiskLevel,
        riskScore: typeof candidate.riskScore === "number" ? candidate.riskScore : 0,
        recommendedMitigations: Array.isArray(candidate.recommendedMitigations)
          ? candidate.recommendedMitigations.filter((m): m is string => typeof m === "string")
          : [],
        source: candidate.source === "database" ? "database" : "local-registry",
        ownerId: typeof candidate.ownerId === "string" ? candidate.ownerId : undefined,
        ownerEmail: typeof candidate.ownerEmail === "string" ? candidate.ownerEmail : undefined,
        status: typeof candidate.status === "string" ? candidate.status : undefined,
        createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : undefined,
        updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : undefined,
        domain: typeof candidate.domain === "string" ? candidate.domain : undefined,
        category: candidate.category,
        whyRisky: typeof candidate.whyRisky === "string" ? candidate.whyRisky : undefined,
        whatCouldGoWrong: typeof candidate.whatCouldGoWrong === "string" ? candidate.whatCouldGoWrong : undefined,
        blastRadius: typeof candidate.blastRadius === "string" ? candidate.blastRadius : undefined,
        blastRadiusScore: typeof candidate.blastRadiusScore === "number" ? candidate.blastRadiusScore : undefined,
        affectedLayers: Array.isArray(candidate.affectedLayers) ? candidate.affectedLayers : undefined,
        riskDimensions: candidate.riskDimensions,
        recommendedAction: typeof candidate.recommendedAction === "string" ? candidate.recommendedAction : undefined,
        potentialConsequences: Array.isArray(candidate.potentialConsequences)
          ? candidate.potentialConsequences.filter((c): c is string => typeof c === "string")
          : undefined,
        // Phase P1: the cached handoff prompt survives a restart like the rest
        // of the analyzed task (the Prisma column is the other store).
        handoffPrompt: typeof candidate.handoffPrompt === "string" ? candidate.handoffPrompt : undefined,
        handoffGeneratedAt:
          typeof candidate.handoffGeneratedAt === "string" ? candidate.handoffGeneratedAt : undefined,
      });
    }
  } catch {
    // Corrupt or unreadable cache file: ignore safely (registry starts empty).
  }
}

function persistRegistryToDisk(env: NodeJS.ProcessEnv = process.env): void {
  const filePath = analyzedTasksFilePath(env);
  if (!filePath) return;
  try {
    nodeMkdirSync(dirnamePath(filePath));
    const records = [...getRegistryMap().values()];
    const tmpPath = `${filePath}.${safePid()}.tmp`;
    nodeWriteFileSync(tmpPath, JSON.stringify(records, null, 2));
    nodeRenameSync(tmpPath, filePath);
  } catch {
    // Best-effort only; in-memory registry remains active for this process.
  }
}

export function registerAnalyzedGovernanceTasks(
  tasks: readonly StoredTaskDetail[],
  env: NodeJS.ProcessEnv = process.env,
): void {
  ensureLoadedFromDisk(env);
  const map = getRegistryMap();
  for (const task of tasks) {
    map.set(task.id, {
      ...task,
      recommendedMitigations: [...task.recommendedMitigations],
      ...(task.affectedLayers ? { affectedLayers: [...task.affectedLayers] } : {}),
      ...(task.potentialConsequences ? { potentialConsequences: [...task.potentialConsequences] } : {}),
    });
  }
  // Bound memory growth in long-running dev servers.
  while (map.size > MAX_REGISTERED_TASKS) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
  persistRegistryToDisk(env);
}

export function clearAnalyzedGovernanceTasks(resetDisk = false, env: NodeJS.ProcessEnv = process.env): void {
  getRegistryMap().clear();
  if (resetDisk) {
    loadedFromDiskForPath = null;
    persistRegistryToDisk(env);
  }
}

/**
 * Phase 7: (re)hydrate the in-memory registry from
 * `.governance/analyzed-tasks.json`. Called at server startup by
 * `createGovernanceRuntime` (both local and Prisma modes, so the defensive
 * fallback lookup is ready before the first request) and by tests simulating
 * a restart. Returns the number of tasks now in the registry.
 */
export function loadAnalyzedTasksFromDisk(env: NodeJS.ProcessEnv = process.env): number {
  loadedFromDiskForPath = null;
  ensureLoadedFromDisk(env);
  return getRegistryMap().size;
}

function cloneStoredTask(task: StoredTaskDetail): StoredTaskDetail {
  return {
    ...task,
    recommendedMitigations: [...task.recommendedMitigations],
    ...(task.affectedLayers ? { affectedLayers: [...task.affectedLayers] } : {}),
    ...(task.potentialConsequences ? { potentialConsequences: [...task.potentialConsequences] } : {}),
    ...(task.riskDimensions ? { riskDimensions: { ...task.riskDimensions } } : {}),
  };
}

/** Every analyzed task currently in the registry (loading from disk first). */
export function listAnalyzedGovernanceTasks(env: NodeJS.ProcessEnv = process.env): StoredTaskDetail[] {
  ensureLoadedFromDisk(env);
  return [...getRegistryMap().values()].map(cloneStoredTask);
}

/** Updates + persists the status of an analyzed task. `false` when unknown. */
export function updateAnalyzedTaskStatus(
  taskId: string,
  status: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  ensureLoadedFromDisk(env);
  const map = getRegistryMap();
  const existing = map.get(taskId);
  if (!existing) return false;
  map.set(taskId, { ...existing, status, updatedAt: new Date().toISOString() });
  persistRegistryToDisk(env);
  return true;
}

/**
 * Phase P1: caches a generated handoff prompt on an analyzed task (local mode).
 * Returns `false` for unknown task ids.
 */
export function updateAnalyzedTaskHandoff(
  taskId: string,
  prompt: string,
  generatedAt: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  ensureLoadedFromDisk(env);
  const map = getRegistryMap();
  const existing = map.get(taskId);
  if (!existing) return false;
  map.set(taskId, { ...existing, handoffPrompt: prompt, handoffGeneratedAt: generatedAt });
  persistRegistryToDisk(env);
  return true;
}

/** Removes every analyzed task of a project (project deletion, local mode). */
export function removeAnalyzedTasksByProject(projectId: string, env: NodeJS.ProcessEnv = process.env): number {
  ensureLoadedFromDisk(env);
  const map = getRegistryMap();
  let removed = 0;
  for (const [taskId, task] of map) {
    if (task.projectId === projectId) {
      map.delete(taskId);
      removed += 1;
    }
  }
  if (removed > 0) persistRegistryToDisk(env);
  return removed;
}

export function findAnalyzedGovernanceTask(
  taskId: string,
  env: NodeJS.ProcessEnv = process.env,
): StoredTaskDetail | null {
  ensureLoadedFromDisk(env);
  const found = getRegistryMap().get(taskId);
  return found ? cloneStoredTask(found) : null;
}

export function findStoredTaskDetail(
  taskId: string,
  env: NodeJS.ProcessEnv = process.env,
): StoredTaskDetail | null {
  return findAnalyzedGovernanceTask(taskId, env);
}
