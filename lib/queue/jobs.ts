import { createHash } from "node:crypto";
import type { JobsOptions } from "bullmq";
import { z } from "zod";
import { ARTIFACT_PATH_PATTERN } from "../autonomy/artifacts";

export const DEVELOPMENT_QUEUE = "development";
export const HUMAN_APPROVAL_QUEUE = "human-approval-gate";
export const START_DEVELOPMENT = "START_DEVELOPMENT";
export const HUMAN_APPROVAL_GATE = "HUMAN_APPROVAL_GATE";

export const riskTierSchema = z.enum(["LOW", "MEDIUM", "HIGH"]);
export const autonomyStateSchema = z.enum([
  "PENDING",
  "RUNNING",
  "BLOCKED_APPROVAL",
  "APPROVED",
  "REJECTED",
  "PEER_REVIEW",
  "VERIFICATION_PENDING",
  "COMPLETED",
  "FAILED",
]);

const idSchema = z.string().trim().min(1).max(160);
const selectionSchema = z.array(z.string().trim().min(1).max(200)).max(32);
const filePathSchema = z.string().max(160).regex(ARTIFACT_PATH_PATTERN);

const baseFilesSchema = z.record(filePathSchema, z.string().max(64_000)).refine(
  (files) => Object.keys(files).length <= 20 && Object.values(files).reduce((sum, file) => sum + file.length, 0) <= 256_000,
  "At most 20 base files and 256000 total characters are allowed",
);

export const developmentJobSchema = z.object({
  taskId: idSchema.optional(),
  id: idSchema.optional(),
  projectId: idSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().trim().min(1).max(20_000).optional(),
  description: z.string().trim().min(1).max(20_000).optional(),
  riskTier: riskTierSchema.optional(),
  riskLevel: riskTierSchema.optional(),
  riskScore: z.number().min(0).max(100).optional(),
  autonomyState: autonomyStateSchema.optional(),
  selectedMitigations: selectionSchema.default([]),
  baseFiles: baseFilesSchema.optional(),
  runId: idSchema.optional(),
  whyRisky: z.string().trim().max(2_000).optional(),
  whatCouldGoWrong: z.string().trim().max(2_000).optional(),
  recommendedAction: z.string().trim().max(2_000).optional(),
}).superRefine((value, ctx) => {
  if (!value.taskId && !value.id) ctx.addIssue({ code: "custom", path: ["taskId"], message: "taskId (or id) is required" });
  if (value.taskId && value.id && value.taskId !== value.id) ctx.addIssue({ code: "custom", path: ["id"], message: "id and taskId disagree" });
  if (!value.riskTier && !value.riskLevel) ctx.addIssue({ code: "custom", path: ["riskTier"], message: "riskTier (or riskLevel) is required" });
  if (value.riskTier && value.riskLevel && value.riskTier !== value.riskLevel) ctx.addIssue({ code: "custom", path: ["riskLevel"], message: "riskTier and riskLevel disagree" });
  if (!value.prompt && !value.description && !value.title) ctx.addIssue({ code: "custom", path: ["prompt"], message: "prompt, description, or title is required" });
}).transform((value) => ({
  taskId: (value.taskId ?? value.id)!,
  projectId: value.projectId,
  title: value.title ?? (value.prompt ?? value.description)!.slice(0, 200),
  prompt: value.prompt ?? value.description ?? value.title!,
  riskTier: (value.riskTier ?? value.riskLevel)!,
  riskScore: value.riskScore,
  autonomyState: value.autonomyState,
  selectedMitigations: value.selectedMitigations,
  baseFiles: value.baseFiles,
  runId: value.runId,
  whyRisky: value.whyRisky,
  whatCouldGoWrong: value.whatCouldGoWrong,
  recommendedAction: value.recommendedAction,
}));

export type DevelopmentJobInput = z.input<typeof developmentJobSchema>;
export type DevelopmentJobData = z.output<typeof developmentJobSchema>;

export interface HumanApprovalJobData {
  taskId: string;
  projectId?: string;
  title: string;
  prompt: string;
  riskTier: "HIGH";
  riskScore?: number;
  selectedMitigations: string[];
  reason: string;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  recommendedAction?: string;
}

export interface QueueWriter<T> {
  add(name: string, data: T, options?: JobsOptions): Promise<{ id?: string } | null | undefined>;
}

function stableId(prefix: string, parts: readonly string[]): string {
  return `${prefix}-${createHash("sha256").update(JSON.stringify(parts)).digest("hex")}`;
}

/** BullMQ custom IDs cannot contain colons; hash untrusted IDs and preserve deduplication. */
export function developmentJobId(taskId: string, runId?: string): string {
  return stableId("dev", [taskId, runId ?? "initial"]);
}

export function approvalJobId(taskId: string): string {
  return stableId("approval", [taskId]);
}

export async function enqueueDevelopment(
  queue: QueueWriter<DevelopmentJobData>,
  input: DevelopmentJobInput,
  options: JobsOptions = {},
) {
  const data = developmentJobSchema.parse(input);
  return queue.add(START_DEVELOPMENT, data, {
    jobId: developmentJobId(data.taskId, data.runId ?? (data.autonomyState === "APPROVED" ? "approved" : undefined)),
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 86_400, count: 1_000 },
    removeOnFail: 100,
    ...options,
  });
}

export async function enqueueHumanApproval(
  queue: QueueWriter<HumanApprovalJobData>,
  data: HumanApprovalJobData,
  options: JobsOptions = {},
) {
  return queue.add(HUMAN_APPROVAL_GATE, data, {
    jobId: approvalJobId(data.taskId),
    removeOnComplete: false,
    removeOnFail: false,
    ...options,
  });
}
