// Post-decision side effects for the approval gate (spec 04):
//   * writes the *trusted* autonomy state (`APPROVED` + approved guardrails, or
//     `REJECTED`) so the Phase 2 router can unlock a HIGH-risk task;
//   * re-enqueues the task on the BullMQ `development` queue.
//
// Both depend on Redis. They are strictly best-effort: the audit entry is
// already committed when this runs, so a missing Redis must never fail the
// decision. The outcome is reported back to the caller (`sideEffects.warnings`)
// and shown in the demo log — nothing claims work was queued when it was not.
//
// Behaviour selection (`GOVERNANCE_ENQUEUE`):
//   auto (default) — attempt only when REDIS_URL is configured;
//   true           — always attempt (surfaces connection errors as warnings);
//   false          — never attempt.

import type { Redis } from "ioredis";
import type { AuditEntry } from "../audit/types";
import type { DecisionSideEffects, SideEffectReport } from "./approvalService";
import type { GovernanceTask } from "./tasks";

export interface DevelopmentSideEffectOptions {
  env?: NodeJS.ProcessEnv;
  /** Overrides REDIS_URL; empty string disables the attempt. */
  redisUrl?: string;
  connectTimeoutMs?: number;
}

type EnqueueMode = "auto" | "true" | "false";

function enqueueMode(value: string | undefined): EnqueueMode {
  const normalized = (value ?? "auto").trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "on") return "true";
  if (normalized === "false" || normalized === "0" || normalized === "off") return "false";
  return "auto";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDevelopmentSideEffects(options: DevelopmentSideEffectOptions = {}): DecisionSideEffects {
  return async ({ entry, task }: { entry: AuditEntry; task: GovernanceTask }): Promise<SideEffectReport> => {
    const env = options.env ?? process.env;
    const mode = enqueueMode(env.GOVERNANCE_ENQUEUE);
    const redisUrl = options.redisUrl ?? env.REDIS_URL ?? "";

    const report: SideEffectReport = {
      enqueue: { attempted: false, queued: false },
      state: { attempted: false, updated: false },
      warnings: [],
    };

    if (mode === "false") {
      report.enqueue.reason = "GOVERNANCE_ENQUEUE=false — queue/state integration disabled.";
      report.state.reason = report.enqueue.reason;
      return report;
    }

    if (!redisUrl) {
      report.enqueue.reason = "REDIS_URL is not configured; the development job was not queued.";
      report.state.reason = "REDIS_URL is not configured; the trusted autonomy state was not written.";
      report.warnings.push(report.enqueue.reason);
      return report;
    }

    const [{ createRedisConnection }, { RedisTaskStateStore }] = await Promise.all([
      import("../queue/connection"),
      import("../autonomy/state"),
    ]);

    let connection: Redis | null = null;
    try {
      connection = createRedisConnection(redisUrl, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
        connectTimeout: options.connectTimeoutMs ?? 1_500,
      });
      connection.on("error", () => undefined);
      await connection.connect();
    } catch (error) {
      report.enqueue.reason = `Redis is unavailable (${message(error)}); the development job was not queued.`;
      report.state.reason = `Redis is unavailable (${message(error)}); the trusted autonomy state was not written.`;
      report.warnings.push(`Redis unavailable: ${message(error)}`);
      await connection?.disconnect();
      return report;
    }

    try {
      const stateStore = new RedisTaskStateStore(connection);
      report.state.attempted = true;
      await stateStore.set({
        taskId: task.id,
        state: entry.decision === "APPROVED" ? "APPROVED" : "REJECTED",
        updatedAt: entry.createdAt,
        ...(entry.decision === "APPROVED" ? { approvedGuardrails: [...entry.selectedMitigations] } : {}),
      });
      report.state.updated = true;
    } catch (error) {
      report.state.reason = `Failed to write the autonomy state: ${message(error)}`;
      report.warnings.push(report.state.reason);
    }

    if (entry.decision === "APPROVED") {
      report.enqueue.attempted = true;
      const { createAutonomyQueues, closeAutonomyQueues } = await import("../queue/connection");
      const { enqueueDevelopment } = await import("../queue/jobs");
      const queues = createAutonomyQueues(connection);
      try {
        const job = await enqueueDevelopment(queues.development, {
          taskId: task.id,
          projectId: task.projectId ?? undefined,
          title: task.title,
          prompt: task.prompt,
          riskTier: task.riskLevel,
          riskScore: task.riskScore,
          autonomyState: "APPROVED",
          selectedMitigations: entry.selectedMitigations,
          runId: `approval-${entry.id}`,
        });
        report.enqueue.queued = true;
        if (job?.id) report.enqueue.jobId = job.id;
      } catch (error) {
        report.enqueue.reason = `Failed to enqueue the approved task: ${message(error)}`;
        report.warnings.push(report.enqueue.reason);
      } finally {
        await closeAutonomyQueues(queues).catch(() => undefined);
      }
    }

    await connection.quit().catch(() => connection?.disconnect());
    return report;
  };
}
