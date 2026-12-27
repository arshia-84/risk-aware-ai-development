// Prisma-backed task repository.
//
// The client is typed structurally (see `lib/audit/prismaStore.ts` for why): the
// sandbox cannot run `prisma generate`. Field names match prisma/schema.prisma.
//
// Phase 7 defensive fallback: when Prisma mode is active but a task is not in
// the database (e.g. it was analyzed while the database was down and only
// reached `.governance/analyzed-tasks.json`), `findTask` checks the local
// registry before returning `null`. This is the lookup half of
// the `TASK_NOT_FOUND` root-cause fix: a store switch between analyze and
// handoff/approve can no longer produce a spurious 404. The fallback is
// logged as a warning and never overrides a database hit.

import type { Actor } from "../auth/actor";
import { normalizeRole } from "../auth/rbac";
import type { PrismaLikeClient } from "../audit/prismaStore";
import { parseRiskDimensions } from "../risk/dimensions";
import type { ComponentCategory, RiskDimensions, RiskLevel } from "../risk/types";
import {
  findAnalyzedGovernanceTask,
    updateAnalyzedTaskHandoff,
  updateAnalyzedTaskStatus,
} from "./taskRegistry";
import type { DecisionTaskStatus, GovernanceTask, GovernanceTaskRepository, ResolvedActor } from "./tasks";

interface PrismaTaskRow {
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
  /** Phase P1 cached handoff prompt columns (absent on pre-P1 rows/fakes). */
  handoffPrompt?: unknown;
  handoffGeneratedAt?: unknown;
  project?: { ownerId?: unknown } | null;
}

interface PrismaUserRow {
  id?: unknown;
  email?: unknown;
  name?: unknown;
  role?: unknown;
  /** Phase P2: persisted unique handle (absent on pre-P2 fakes/rows). */
  username?: unknown;
}

const RISK_LEVELS: readonly RiskLevel[] = ["LOW", "MEDIUM", "HIGH"];

function isRiskLevel(value: unknown): value is RiskLevel {
  return typeof value === "string" && (RISK_LEVELS as readonly string[]).includes(value);
}

/**
 * `TaskComponent.mitigations` is a `String?` in the schema (Phase 0 decision).
 * Accepts a JSON array of strings, or a newline/semicolon/comma separated list.
 */
export function parseMitigations(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  }
  if (typeof value !== "string" || value.trim() === "") return [];

  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
      }
    } catch {
      // Fall through to the delimiter split below.
    }
  }
  return trimmed
    .split(/\r?\n|;|,(?=\s)/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function createPrismaTaskRepository(
  client: PrismaLikeClient,
  env: NodeJS.ProcessEnv = process.env,
): GovernanceTaskRepository & { prismaClient: PrismaLikeClient } {
  function localFallback(taskId: string, reason: string): GovernanceTask | null {
    const fallback = findAnalyzedGovernanceTask(taskId, env);
    if (!fallback) return null;
    console.warn(
      `[governance] task "${taskId}" not found via Prisma (${reason}); using the local registry fallback (project=${
        fallback.projectId ?? "unknown"
      }).`,
    );
    return fallback;
  }

  return {
    kind: "database",
    prismaClient: client,

    async findTask(taskId: string): Promise<GovernanceTask | null> {
      let row: PrismaTaskRow | null = null;
      try {
        row = (await client.taskComponent.findUnique({
          where: { id: taskId },
          include: { project: { select: { ownerId: true } } },
        })) as PrismaTaskRow | null;
      } catch (error) {
        return localFallback(taskId, `database lookup failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!row || typeof row.id !== "string") {
        return localFallback(taskId, "no TaskComponent row exists");
      }
      const title = typeof row.title === "string" ? row.title : row.id;
      const mitigations = parseMitigations(row.mitigations);
      // Rich detail (prompt text, blast radius, …) is not fully stored in
      // TaskComponent; when a local copy exists, use it to fill the gaps —
      // the database row remains authoritative for tier/score/status.
      const detail = findAnalyzedGovernanceTask(taskId, env);
      const projectOwnerId =
        row.project && typeof row.project.ownerId === "string" ? row.project.ownerId : undefined;
      return {
        id: row.id,
        projectId: typeof row.projectId === "string" ? row.projectId : (detail?.projectId ?? null),
        title,
        prompt: detail?.prompt ?? title,
        riskLevel: isRiskLevel(row.riskLevel) ? row.riskLevel : (detail?.riskLevel ?? "HIGH"),
        riskScore: typeof row.riskScore === "number" ? row.riskScore : (detail?.riskScore ?? 0),
        recommendedMitigations: mitigations.length > 0 ? mitigations : (detail?.recommendedMitigations ?? []),
        source: "database",
        ...(projectOwnerId ? { ownerId: projectOwnerId } : detail?.ownerId ? { ownerId: detail.ownerId } : {}),
        ...(detail?.ownerEmail ? { ownerEmail: detail.ownerEmail } : {}),
        ...(typeof row.status === "string" ? { status: row.status } : detail?.status ? { status: detail.status } : {}),
        ...(typeof row.category === "string"
          ? { category: row.category as ComponentCategory }
          : detail?.category
            ? { category: detail.category }
            : {}),
        ...(typeof row.reasoning === "string" ? { whyRisky: row.reasoning } : detail?.whyRisky ? { whyRisky: detail.whyRisky } : {}),
        ...(typeof row.failureModes === "string"
          ? { whatCouldGoWrong: row.failureModes }
          : detail?.whatCouldGoWrong
            ? { whatCouldGoWrong: detail.whatCouldGoWrong }
            : {}),
        ...(detail?.blastRadius ? { blastRadius: detail.blastRadius } : {}),
        ...(detail?.blastRadiusScore !== undefined ? { blastRadiusScore: detail.blastRadiusScore } : {}),
        ...(detail?.affectedLayers ? { affectedLayers: [...detail.affectedLayers] } : {}),
        ...(() => {
          // Phase P4: accept both shapes (Json object and JSON string) so a task
          // loaded straight from the database keeps its dimension breakdown.
          const dimensions: RiskDimensions | null = parseRiskDimensions(row.dimensions);
          if (dimensions) return { riskDimensions: dimensions };
          return detail?.riskDimensions ? { riskDimensions: { ...detail.riskDimensions } } : {};
        })(),
        ...(detail?.recommendedAction ? { recommendedAction: detail.recommendedAction } : {}),
        ...(detail?.potentialConsequences ? { potentialConsequences: [...detail.potentialConsequences] } : {}),
        ...(detail?.domain ? { domain: detail.domain } : {}),
        // Phase P1: the column is authoritative for the cached prompt; the
        // local copy is only a fallback for a row written before the column
        // existed (or a task that only exists in the registry).
        ...(typeof row.handoffPrompt === "string" && row.handoffPrompt
          ? {
              handoffPrompt: row.handoffPrompt,
              ...(row.handoffGeneratedAt ? { handoffGeneratedAt: String(row.handoffGeneratedAt) } : {}),
            }
          : detail?.handoffPrompt
            ? {
                handoffPrompt: detail.handoffPrompt,
                ...(detail.handoffGeneratedAt ? { handoffGeneratedAt: detail.handoffGeneratedAt } : {}),
              }
            : {}),
      };
    },

    async resolveActor(actor: Actor): Promise<ResolvedActor | null> {
      const row = (await client.user.findUnique({ where: { email: actor.email } })) as PrismaUserRow | null;
      if (!row || typeof row.id !== "string" || typeof row.email !== "string") return null;
      const role = normalizeRole(row.role);
      if (!role) return null;
      // The persisted role is authoritative — a claimed header role cannot elevate.
      return {
        id: row.id,
        email: row.email,
        role,
        ...(typeof row.name === "string" && row.name ? { name: row.name } : {}),
        ...(typeof row.username === "string" && row.username ? { username: row.username.toLowerCase() } : {}),
      };
    },

    async setTaskStatus(taskId: string, status: DecisionTaskStatus): Promise<boolean> {
      let updated = false;
      try {
        await client.taskComponent.update({ where: { id: taskId }, data: { status } });
        updated = true;
      } catch {
        updated = false;
      }
      // Keep the defensive local copy in sync so a later fallback lookup
      // reports the same status the database would have.
      const localUpdated = updateAnalyzedTaskStatus(taskId, status, env);
      return updated || localUpdated;
    },

    async saveHandoffPrompt(taskId: string, prompt: string, generatedAt: string): Promise<boolean> {
      let updated = false;
      try {
        await client.taskComponent.update({
          where: { id: taskId },
          data: { handoffPrompt: prompt, handoffGeneratedAt: new Date(generatedAt) },
        });
        updated = true;
      } catch {
        updated = false;
      }
      // Mirror into the registry so a fallback lookup (database down / task
      // only in `.governance/analyzed-tasks.json`) serves the same cached text.
      const localUpdated = updateAnalyzedTaskHandoff(taskId, prompt, generatedAt, env);
      return updated || localUpdated;
    },
  };
}
