// Trusted, server-side catalog & analyzed task registry for the governance layer.
//
// Two sources live here:
//   1. Static canonical `DEMO_TASKS` — the 3 baseline HIGH-risk demo tasks used
//      by Phase 3 tests and README curl examples (`authentication`,
//      `payment-integration`, `authorization-system`). Never modified.
//   2. Dynamic analyzed-task registry — populated server-side whenever
//      `POST /api/projects/analyze` runs in local/no-DB mode, so every HIGH or
//      MEDIUM component analyzed from any prompt can be legitimately approved,
//      rejected, audited, executed, and sent through VCS policy without a DB.
//
// Analyzed tasks are kept on `globalThis` (shared across Next.js route chunks)
// and persisted best-effort to `.governance/analyzed-tasks.json` when
// `GOVERNANCE_AUDIT_STORE !== "memory"` (matching `FileAuditLedgerStore`).
//
// Phase 7 (TASK_NOT_FOUND root-cause fix): the registry is hydrated from that
// JSON file at server startup (`loadAnalyzedTasksFromDisk`, called by
// `createGovernanceRuntime`) and lazily on first lookup, so a process restart
// in no-DB mode does not lose previously analyzed tasks. Previously the
// in-memory map was only repopulated opportunistically, and a restart (or a
// cleared map) made `findTask` miss tasks that were safe on disk.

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
import type { TaskDataSource } from "../audit/types";
import type { ComponentCategory, RiskDimensions, RiskLevel } from "../risk/types";
import type { GovernanceTask } from "./tasks";

/** Synthetic project id used by the demo; `GET /api/projects/demo-project/audit`. */
export const DEMO_PROJECT_ID = "demo-project";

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

export const DEMO_TASKS: readonly StoredTaskDetail[] = [
  {
    id: "authentication",
    projectId: DEMO_PROJECT_ID,
    title: "Authentication",
    domain: "security",
    category: "SECURITY",
    prompt: "Implement session issuance with password hashing, MFA review, and HttpOnly/SameSite cookie attributes.",
    riskLevel: "HIGH",
    riskScore: 88,
    whyRisky: "Auth flaws compromise every user account simultaneously; AI-generated token or cookie logic carries high cryptographic risk.",
    whatCouldGoWrong: "Weak session TTLs, missing HttpOnly/SameSite flags, timing leaks, or broken refresh-token rotation.",
    blastRadius: "CRITICAL (88/100) across [frontend, backend, database] — Auth/AuthZ 92/100, Data Sensitivity 75/100, External API 40/100, Infra/Schema 45/100.",
    blastRadiusScore: 88,
    affectedLayers: ["frontend", "backend", "database"],
    recommendedAction: "HOLD — Requires human security approval before code generation or PR merge.",
    potentialConsequences: [
      "Account takeover (ATO) across user base",
      "Replayable session tokens after logout",
    ],
    recommendedMitigations: [
      "Argon2id/bcrypt hashing & short-lived access tokens",
      "HttpOnly, Secure, SameSite=Lax cookies + MFA review",
    ],
    source: "demo-catalog",
  },
  {
    id: "payment-integration",
    projectId: DEMO_PROJECT_ID,
    title: "Payment Integration",
    domain: "financial",
    category: "PAYMENTS",
    prompt: "Implement billing webhook verification with raw-body HMAC signature checks and idempotent subscription reconciliation.",
    riskLevel: "HIGH",
    riskScore: 94,
    whyRisky: "Direct financial impact: bugs can double-charge customers, grant unpaid upgrades, or drop webhook reconciliation.",
    whatCouldGoWrong: "Missing webhook HMAC verification allowing forged paid events, or non-idempotent retries causing duplicate charges.",
    blastRadius: "CRITICAL (94/100) across [backend, frontend, external-ap] — Financial/Billing 96/100, External API 72/100, Data Sensitivity 78/100.",
    blastRadiusScore: 94,
    affectedLayers: ["backend", "frontend", "external-ap"],
    recommendedAction: "HOLD — Requires human finance/security sign-off before code generation or PR merge.",
    potentialConsequences: [
      "Direct revenue loss or unauthorized refunds",
      "Chargebacks and compliance/PCI audit failures",
    ],
    recommendedMitigations: [
      "Verify raw-body webhook HMAC signatures",
      "Enforce idempotency keys & ledger reconciliation",
    ],
    source: "demo-catalog",
  },
  {
    id: "authorization-system",
    projectId: DEMO_PROJECT_ID,
    title: "Authorization System",
    domain: "security",
    category: "SECURITY",
    prompt: "Implement a default-deny RBAC/ABAC policy engine with a centralized permission matrix and IDOR test coverage.",
    riskLevel: "HIGH",
    riskScore: 91,
    whyRisky: "Authorization bypasses (IDOR / privilege escalation) let authenticated users read or mutate restricted resources.",
    whatCouldGoWrong: "Default-allow fallbacks, missing ownership checks on delete/export routes, or stale role caches.",
    blastRadius: "CRITICAL (91/100) across [backend, frontend, database] — Auth/AuthZ 95/100, Data Sensitivity 68/100, External API 45/100.",
    blastRadiusScore: 91,
    affectedLayers: ["backend", "frontend", "database"],
    recommendedAction: "HOLD — Requires human authorization policy review before code generation or PR merge.",
    potentialConsequences: [
      "Privilege escalation from member to workspace admin",
      "Unauthorized export or deletion of sensitive projects",
    ],
    recommendedMitigations: [
      "Default-deny policy evaluation on every route",
      "Centralized permission matrix + IDOR test suite",
    ],
    source: "demo-catalog",
  },
];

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
        projectId: typeof candidate.projectId === "string" ? candidate.projectId : DEMO_PROJECT_ID,
        title: candidate.title,
        prompt: typeof candidate.prompt === "string" ? candidate.prompt : candidate.title,
        riskLevel: candidate.riskLevel as RiskLevel,
        riskScore: typeof candidate.riskScore === "number" ? candidate.riskScore : 0,
        recommendedMitigations: Array.isArray(candidate.recommendedMitigations)
          ? candidate.recommendedMitigations.filter((m): m is string => typeof m === "string")
          : [],
        source: (candidate.source as TaskDataSource) ?? "demo-catalog",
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
    // Corrupt or unreadable cache file: ignore safely so the baseline catalog still works.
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
 * Returns `false` for tasks this registry does not own (static catalog tasks).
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

export function findDemoTask(taskId: string): StoredTaskDetail | null {
  return DEMO_TASKS.find((task) => task.id === taskId) ?? null;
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
  return findAnalyzedGovernanceTask(taskId, env) ?? findDemoTask(taskId);
}
