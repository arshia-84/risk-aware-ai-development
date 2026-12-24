import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createAutonomyQueues, createRedisConnection, closeAutonomyQueues, enqueueDevelopment } from "../../lib/queue/connection";
import { riskTierSchema } from "../../lib/queue/jobs";

async function main() {
  if (existsSync(".env") && typeof process.loadEnvFile === "function") process.loadEnvFile(".env");
  const tier = riskTierSchema.parse((process.argv[2] ?? "LOW").toUpperCase());
  const prompt = process.argv[3] ?? "Normalize a display name and reject empty input";
  const taskId = process.env.TASK_ID || `demo-${randomUUID()}`;
  const connection = createRedisConnection();
  const queues = createAutonomyQueues(connection);
  try {
    const job = await enqueueDevelopment(queues.development, { taskId, title: prompt, prompt, riskTier: tier });
    console.info(`Queued ${tier} task ${taskId} as ${job?.id ?? "unknown"}`);
  } finally {
    await closeAutonomyQueues(queues);
    await connection.quit();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
