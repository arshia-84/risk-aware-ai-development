import { autonomyStateSchema } from "../queue/jobs";
import type { TaskStateRecord } from "./types";

export interface TaskStateStore {
  get(taskId: string): Promise<TaskStateRecord | null>;
  set(record: TaskStateRecord): Promise<void>;
}

export class InMemoryTaskStateStore implements TaskStateStore {
  private readonly records = new Map<string, TaskStateRecord>();

  async get(taskId: string): Promise<TaskStateRecord | null> {
    const record = this.records.get(taskId);
    return record ? structuredClone(record) : null;
  }

  async set(record: TaskStateRecord): Promise<void> {
    this.records.set(record.taskId, structuredClone(record));
  }
}

export interface RedisStateConnection {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

/** Redis is the Phase 2 state store; the Prisma/approval integration is Phase 3. */
export class RedisTaskStateStore implements TaskStateStore {
  constructor(
    private readonly redis: RedisStateConnection,
    private readonly prefix = "autonomy:task:",
  ) {}

  key(taskId: string): string {
    return `${this.prefix}${encodeURIComponent(taskId)}`;
  }

  async get(taskId: string): Promise<TaskStateRecord | null> {
    const value = await this.redis.get(this.key(taskId));
    if (value === null) return null;
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || !("taskId" in parsed) || parsed.taskId !== taskId || !("state" in parsed) || !autonomyStateSchema.safeParse(parsed.state).success) {
      throw new Error(`Invalid autonomy state for task ${taskId}`);
    }
    return parsed as TaskStateRecord;
  }

  async set(record: TaskStateRecord): Promise<void> {
    await this.redis.set(this.key(record.taskId), JSON.stringify(record));
  }
}
