import { Queue, type QueueOptions } from "bullmq";
import Redis, { type RedisOptions } from "ioredis";
import {
  DEVELOPMENT_QUEUE,
  HUMAN_APPROVAL_QUEUE,
  type DevelopmentJobData,
  type HumanApprovalJobData,
} from "./jobs";

export { DEVELOPMENT_QUEUE, HUMAN_APPROVAL_QUEUE, START_DEVELOPMENT, HUMAN_APPROVAL_GATE, developmentJobSchema } from "./jobs";
export { approvalJobId, developmentJobId, enqueueDevelopment, enqueueHumanApproval } from "./jobs";
export type { DevelopmentJobData, DevelopmentJobInput, HumanApprovalJobData, QueueWriter } from "./jobs";

export const DEFAULT_REDIS_URL = "redis://localhost:6379";

/** BullMQ requires maxRetriesPerRequest: null; lazyConnect keeps imports side-effect free. */
export function createRedisConnection(url = process.env.REDIS_URL || DEFAULT_REDIS_URL, options: RedisOptions = {}): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
    retryStrategy: (times) => Math.min(times * 250, 2_000),
    ...options,
  });
}

export function createAutonomyQueues(connection: Redis, options: Omit<QueueOptions, "connection"> = {}) {
  return {
    development: new Queue<DevelopmentJobData>(DEVELOPMENT_QUEUE, { connection, ...options }),
    approval: new Queue<HumanApprovalJobData>(HUMAN_APPROVAL_QUEUE, { connection, ...options }),
  };
}

export async function closeAutonomyQueues(queues: ReturnType<typeof createAutonomyQueues>): Promise<void> {
  await Promise.all([queues.development.close(), queues.approval.close()]);
}
