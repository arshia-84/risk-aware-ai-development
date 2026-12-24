import { existsSync } from "node:fs";
import path from "node:path";
import { Worker, type WorkerOptions } from "bullmq";
import type Redis from "ioredis";
import { createReviewableDiff } from "../../lib/autonomy/diff";
import { routeAutonomy } from "../../lib/autonomy/router";
import { RedisTaskStateStore, type TaskStateStore } from "../../lib/autonomy/state";
import type { AutonomyState, DevelopmentResult, PipelineEvent, PipelineEventType } from "../../lib/autonomy/types";
import { createCodeGenerator, type CodeGenerator } from "../../lib/ai/codeGenerator";
import {
  approvalJobId,
  DEVELOPMENT_QUEUE,
  developmentJobSchema,
  enqueueHumanApproval,
  START_DEVELOPMENT,
  type DevelopmentJobData,
  type HumanApprovalJobData,
  type QueueWriter,
} from "../../lib/queue/jobs";
import { closeAutonomyQueues, createAutonomyQueues, createRedisConnection } from "../../lib/queue/connection";
import { createSandboxRunner } from "../../lib/sandbox/runner";
import { createStaticChecker } from "../../lib/sandbox/staticCheck";
import { combineVerification, type SandboxRunner, type StaticChecker } from "../../lib/sandbox/types";

export interface DevelopmentJob {
  data: unknown;
  name?: string;
  log?: (message: string) => Promise<unknown>;
  updateProgress?: (progress: number) => Promise<unknown>;
}

export interface DevelopmentDependencies {
  generator: CodeGenerator;
  runner: SandboxRunner;
  staticChecker: StaticChecker;
  stateStore: TaskStateStore;
  approvalQueue: QueueWriter<HumanApprovalJobData>;
  now?: () => string;
  logger?: (event: PipelineEvent, taskId: string) => void;
}

function event(type: PipelineEventType, message: string, now: () => string): PipelineEvent {
  return { type, message, at: now() };
}

function stateForVerification(state: "PASS" | "FAIL" | "SKIPPED" | "ERROR"): AutonomyState {
  if (state === "PASS") return "COMPLETED";
  if (state === "SKIPPED") return "VERIFICATION_PENDING";
  return "FAILED";
}

/** Redis-independent processor: accepts a BullMQ job shape and injectable dependencies. */
export async function processDevelopmentJob(job: DevelopmentJob, dependencies: DevelopmentDependencies): Promise<DevelopmentResult> {
  if (job.name && job.name !== START_DEVELOPMENT) throw new Error(`Unsupported development job: ${job.name}`);
  const data = developmentJobSchema.parse(job.data);
  const now = dependencies.now ?? (() => new Date().toISOString());
  const previous = await dependencies.stateStore.get(data.taskId);
  const events: PipelineEvent[] = [];
  const emit = async (type: PipelineEventType, message: string) => {
    const entry = event(type, message, now);
    events.push(entry);
    dependencies.logger?.(entry, data.taskId);
    await job.log?.(`${type}: ${message}`);
  };
  const save = async (result: DevelopmentResult) => {
    await dependencies.stateStore.set({ taskId: data.taskId, state: result.state, updatedAt: now(), result, ...(previous?.approvedGuardrails ? { approvedGuardrails: previous.approvedGuardrails } : {}) });
  };

  // Job payloads are not an approval authority. Only a trusted persisted APPROVED state can unlock HIGH.
  const route = routeAutonomy({ riskTier: data.riskTier, autonomyState: previous?.state });
  const base = { taskId: data.taskId, projectId: data.projectId, riskTier: data.riskTier, action: route.action };
  await emit("STARTED", `Routing ${data.riskTier} task`);
  await job.updateProgress?.(10);

  if (route.action === "HUMAN_APPROVAL_GATE") {
    if (previous?.state === "BLOCKED_APPROVAL" && previous.result?.gateJobId) {
      await emit("HIGH_RISK_INTERCEPTED", "HIGH risk remains blocked; Human Approval Gate job is already queued");
      const result: DevelopmentResult = { ...base, state: "BLOCKED_APPROVAL", events, gateJobId: previous.result.gateJobId };
      await save(result);
      await job.updateProgress?.(100);
      return result;
    }
    const gateJobId = approvalJobId(data.taskId);
    const reason = "HIGH risk intercepted before code generation; Human Approval Gate is required.";
    await emit("HIGH_RISK_INTERCEPTED", reason);
    await save({ ...base, state: "BLOCKED_APPROVAL", events: [...events] });
    await enqueueHumanApproval(dependencies.approvalQueue, {
      taskId: data.taskId,
      projectId: data.projectId,
      title: data.title,
      prompt: data.prompt,
      riskTier: "HIGH",
      riskScore: data.riskScore,
      selectedMitigations: data.selectedMitigations,
      reason,
      whyRisky: data.whyRisky,
      whatCouldGoWrong: data.whatCouldGoWrong,
      recommendedAction: data.recommendedAction,
    });
    const result: DevelopmentResult = { ...base, state: "BLOCKED_APPROVAL", events, gateJobId };
    await save(result);
    await job.updateProgress?.(100);
    return result;
  }

  if (route.action === "HALT") {
    await emit("HIGH_RISK_INTERCEPTED", "HIGH risk was rejected; generation remains halted");
    const result: DevelopmentResult = { ...base, state: "REJECTED", events };
    await save(result);
    await job.updateProgress?.(100);
    return result;
  }

  try {
    await save({ ...base, state: "RUNNING", events: [...events] });
    await emit("GENERATING", "Generating implementation and Vitest tests");
    await job.updateProgress?.(25);
    const selectedMitigations = previous?.state === "APPROVED" && data.riskTier === "HIGH"
      ? [...new Set([...(previous.approvedGuardrails ?? []), ...data.selectedMitigations])]
      : data.selectedMitigations;
    const generatedCode = await dependencies.generator.generate({
      taskId: data.taskId,
      title: data.title,
      prompt: data.prompt,
      riskTier: data.riskTier,
      selectedMitigations,
      baseFiles: data.baseFiles,
    });
    await emit("GENERATED", `Generated ${generatedCode.files.length} files (${generatedCode.source})`);
    await job.updateProgress?.(50);
    const diff = route.requirePeerReview ? createReviewableDiff(generatedCode.files, data.baseFiles) : undefined;

    await emit("VERIFICATION_STARTED", "Running static checks and isolated tests");
    const staticCheck = await dependencies.staticChecker.check({ files: generatedCode.files, guardrails: generatedCode.guardrails });
    const tests = staticCheck.status === "FAIL" || staticCheck.status === "ERROR"
      ? { status: "SKIPPED" as const, mode: "fallback" as const, stdout: "", stderr: "", exitCode: null, coverage: null, reason: "Static checks did not pass; generated tests were not executed." }
      : await dependencies.runner.run({ files: generatedCode.files, guardrails: generatedCode.guardrails });
    const verification = combineVerification(staticCheck, tests, generatedCode.unimplementedGuardrails);
    await emit("VERIFICATION_COMPLETED", `Verification: ${verification.status}; tests: ${tests.status}${tests.reason ? ` (${tests.reason})` : ""}`);
    await job.updateProgress?.(90);

    const state = route.requirePeerReview ? "PEER_REVIEW" : stateForVerification(verification.status);
    if (route.requirePeerReview) await emit("PEER_REVIEW_REQUIRED", "Diff is ready; peer review is required before merge");
    else if (state === "COMPLETED") await emit("COMPLETED", "Static checks and isolated tests passed");
    else if (state === "FAILED") await emit("FAILED", "Verification failed or encountered an infrastructure error");
    const result: DevelopmentResult = { ...base, state, events, generatedCode, diff, verification };
    await save(result);
    await job.updateProgress?.(100);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await emit("FAILED", message);
    await save({ ...base, state: "FAILED", events, error: message });
    throw error;
  }
}

export interface DevWorkerOptions {
  connection?: Redis;
  redisUrl?: string;
  concurrency?: number;
  generator?: CodeGenerator;
  runner?: SandboxRunner;
  staticChecker?: StaticChecker;
  stateStore?: TaskStateStore;
  approvalQueue?: QueueWriter<HumanApprovalJobData>;
  logger?: DevelopmentDependencies["logger"];
  workerOptions?: Omit<WorkerOptions, "connection" | "concurrency">;
}

export function createDevWorker(options: DevWorkerOptions = {}) {
  const connection = options.connection ?? createRedisConnection(options.redisUrl);
  const queues = createAutonomyQueues(connection);
  const dependencies: DevelopmentDependencies = {
    generator: options.generator ?? createCodeGenerator(),
    runner: options.runner ?? createSandboxRunner(),
    staticChecker: options.staticChecker ?? createStaticChecker(),
    stateStore: options.stateStore ?? new RedisTaskStateStore(connection),
    approvalQueue: options.approvalQueue ?? queues.approval,
    logger: options.logger,
  };
  const worker = new Worker<DevelopmentJobData, DevelopmentResult>(DEVELOPMENT_QUEUE, (job) => processDevelopmentJob(job, dependencies), {
    connection,
    concurrency: options.concurrency ?? 1,
    ...options.workerOptions,
  });
  return {
    worker,
    queues,
    connection,
    async close() {
      await worker.close();
      await closeAutonomyQueues(queues);
      if (!options.connection) await connection.quit();
    },
  };
}

export const startDevWorker = createDevWorker;

async function main() {
  if (existsSync(".env") && typeof process.loadEnvFile === "function") process.loadEnvFile(".env");
  const service = createDevWorker({ logger: (entry, taskId) => console.info(`[${taskId}] ${entry.type}: ${entry.message}`) });
  service.worker.on("ready", () => console.info(`Development worker listening on ${DEVELOPMENT_QUEUE} for ${START_DEVELOPMENT}`));
  service.worker.on("failed", (job, error) => console.error(`[${job?.id ?? "unknown"}] ${error.message}`));
  service.worker.on("error", (error) => console.error(`[redis] ${error.message}`));
  service.connection.on("error", (error) => console.error(`[redis] ${error.message}`));
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await service.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && path.basename(process.argv[1]) === "devWorker.ts") {
  void main().catch((error) => { console.error(error); process.exitCode = 1; });
}
