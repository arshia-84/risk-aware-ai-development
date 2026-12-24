import { describe, expect, it, vi } from "vitest";
import { InMemoryTaskStateStore, RedisTaskStateStore } from "../../lib/autonomy/state";
import { createRedisConnection } from "../../lib/queue/connection";
import { approvalJobId, developmentJobId, developmentJobSchema, enqueueDevelopment, enqueueHumanApproval, HUMAN_APPROVAL_GATE, START_DEVELOPMENT } from "../../lib/queue/jobs";

describe("queue contracts and producers", () => {
  it("normalizes Phase 1 aliases and enqueues START_DEVELOPMENT", async () => {
    const add = vi.fn().mockResolvedValue({ id: "job" });
    await enqueueDevelopment({ add }, { id: "component-1", title: "Task", riskLevel: "LOW", recommendedAction: "Review" });
    expect(add).toHaveBeenCalledWith(START_DEVELOPMENT, expect.objectContaining({ taskId: "component-1", riskTier: "LOW", prompt: "Task", selectedMitigations: [], recommendedAction: "Review" }), expect.objectContaining({ jobId: developmentJobId("component-1"), attempts: 3, backoff: { type: "exponential", delay: 1_000 } }));
  });

  it("uses stable, BullMQ-safe IDs and distinct IDs for an explicit rerun", async () => {
    const add = vi.fn().mockResolvedValue({ id: "job" });
    await enqueueDevelopment({ add }, { taskId: "a:b", title: "Task", riskTier: "HIGH", autonomyState: "APPROVED" });
    expect(add.mock.calls[0][2].jobId).toBe(developmentJobId("a:b", "approved"));
    expect(developmentJobId("a:b")).not.toBe(developmentJobId("a:b", "approved"));
    expect(developmentJobId("a:b")).not.toContain(":");
    expect(approvalJobId("a:b")).not.toContain(":");
  });

  it("rejects conflicting aliases and unsafe base file paths", () => {
    expect(() => developmentJobSchema.parse({ taskId: "a", riskTier: "LOW", riskLevel: "HIGH", prompt: "x" })).toThrow();
    expect(() => developmentJobSchema.parse({ taskId: "a", riskTier: "LOW", prompt: "x", baseFiles: { "src/../evil.ts": "x" } })).toThrow();
  });

  it("enqueues a stable Human Approval Gate job with no automatic removal", async () => {
    const add = vi.fn().mockResolvedValue({ id: "gate" });
    await enqueueHumanApproval({ add }, { taskId: "a", title: "Task", prompt: "Task", riskTier: "HIGH", selectedMitigations: [], reason: "intercepted" });
    expect(add).toHaveBeenCalledWith(HUMAN_APPROVAL_GATE, expect.objectContaining({ riskTier: "HIGH", reason: "intercepted" }), expect.objectContaining({ jobId: approvalJobId("a"), removeOnComplete: false, removeOnFail: false }));
  });

  it("creates a lazy BullMQ-compatible Redis connection without connecting", () => {
    const connection = createRedisConnection("redis://127.0.0.1:6399");
    expect(connection.options.maxRetriesPerRequest).toBeNull();
    expect(connection.options.lazyConnect).toBe(true);
    expect(connection.status).toBe("wait");
    connection.disconnect();
  });
});

describe("state stores", () => {
  it("stores and clones in-memory state", async () => {
    const store = new InMemoryTaskStateStore();
    const record = { taskId: "a", state: "PEER_REVIEW" as const, updatedAt: "now" };
    await store.set(record);
    const first = await store.get("a");
    expect(first).toEqual(record);
    if (first) first.state = "FAILED";
    expect((await store.get("a"))?.state).toBe("PEER_REVIEW");
  });

  it("uses mocked Redis without a live server and rejects corrupt state", async () => {
    const get = vi.fn().mockResolvedValue(null);
    const set = vi.fn().mockResolvedValue("OK");
    const store = new RedisTaskStateStore({ get, set });
    expect(await store.get("a b")).toBeNull();
    await store.set({ taskId: "a b", state: "PEER_REVIEW", updatedAt: "now" });
    expect(set).toHaveBeenCalledWith("autonomy:task:a%20b", JSON.stringify({ taskId: "a b", state: "PEER_REVIEW", updatedAt: "now" }));
    get.mockResolvedValue(JSON.stringify({ taskId: "wrong", state: "PEER_REVIEW" }));
    await expect(store.get("a b")).rejects.toThrow("Invalid autonomy state");
  });
});
