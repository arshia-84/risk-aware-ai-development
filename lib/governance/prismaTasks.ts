// Prisma-backed task repository.
//
// The client is typed structurally (see `lib/audit/prismaStore.ts` for why): the
// sandbox cannot run `prisma generate`. Field names match prisma/schema.prisma.

import type { Actor } from "../auth/actor";
import { normalizeRole } from "../auth/rbac";
import type { PrismaLikeClient } from "../audit/prismaStore";
import type { RiskLevel } from "../risk/types";
import type { DecisionTaskStatus, GovernanceTask, GovernanceTaskRepository, ResolvedActor } from "./tasks";

interface PrismaTaskRow {
  id?: unknown;
  projectId?: unknown;
  title?: unknown;
  riskLevel?: unknown;
  riskScore?: unknown;
  mitigations?: unknown;
  reasoning?: unknown;
}

interface PrismaUserRow {
  id?: unknown;
  email?: unknown;
  name?: unknown;
  role?: unknown;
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
): GovernanceTaskRepository & { prismaClient: PrismaLikeClient } {
  return {
    kind: "database",
    prismaClient: client,

    async findTask(taskId: string): Promise<GovernanceTask | null> {
      const row = (await client.taskComponent.findUnique({ where: { id: taskId } })) as PrismaTaskRow | null;
      if (!row || typeof row.id !== "string") return null;
      const title = typeof row.title === "string" ? row.title : row.id;
      return {
        id: row.id,
        projectId: typeof row.projectId === "string" ? row.projectId : null,
        title,
        prompt: title,
        riskLevel: isRiskLevel(row.riskLevel) ? row.riskLevel : "HIGH",
        riskScore: typeof row.riskScore === "number" ? row.riskScore : 0,
        recommendedMitigations: parseMitigations(row.mitigations),
        source: "database",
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
      };
    },

    async setTaskStatus(taskId: string, status: DecisionTaskStatus): Promise<boolean> {
      try {
        await client.taskComponent.update({ where: { id: taskId }, data: { status } });
        return true;
      } catch {
        return false;
      }
    },
  };
}
