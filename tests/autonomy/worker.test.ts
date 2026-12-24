import { describe, expect, it, vi } from "vitest";
import { InMemoryTaskStateStore } from "../../lib/autonomy/state";
import type { GeneratedCode } from "../../lib/ai/codeGenerator";
import { approvalJobId, HUMAN_APPROVAL_GATE, START_DEVELOPMENT } from "../../lib/queue/jobs";
import type { StaticCheckResult, TestRunResult } from "../../lib/sandbox/types";
import { processDevelopmentJob, type DevelopmentDependencies } from "../../src/workers/devWorker";

const generated: GeneratedCode = { source: "fallback", summary: "Mock", guardrails: [], files: [{ path: "src/module.ts", kind: "implementation", content: "export const value = 1;\n" }, { path: "tests/module.test.ts", kind: "test", content: 'import { it } from "vitest"; it("works", () => {});\n' }] };
const staticPass: StaticCheckResult = { status: "PASS", treeSitter: { status: "PASS" }, semgrep: { status: "SKIPPED", reason: "not installed" }, findings: [] };
const testPass: TestRunResult = { status: "PASS", mode: "docker", stdout: "passed", stderr: "", exitCode: 0, coverage: null };
const testSkip: TestRunResult = { status: "SKIPPED", mode: "fallback", stdout: "", stderr: "", exitCode: null, coverage: null, reason: "Docker unavailable" };

function dependencies() {
  const generator = { generate: vi.fn().mockResolvedValue(generated) };
  const staticChecker = { check: vi.fn().mockResolvedValue(staticPass) };
  const runner = { run: vi.fn().mockResolvedValue(testPass) };
  const approvalQueue = { add: vi.fn().mockResolvedValue({ id: "gate" }) };
  const stateStore = new InMemoryTaskStateStore();
  const deps: DevelopmentDependencies = { generator, staticChecker, runner, approvalQueue, stateStore, now: () => "2026-01-01T00:00:00.000Z" };
  return { deps, generator, staticChecker, runner, approvalQueue, stateStore };
}

function job(riskTier: "LOW" | "MEDIUM" | "HIGH", extra: Record<string, unknown> = {}) {
  return { name: START_DEVELOPMENT, data: { taskId: "task-1", title: "Task", prompt: "Implement task", riskTier, ...extra }, log: vi.fn().mockResolvedValue(undefined), updateProgress: vi.fn().mockResolvedValue(undefined) };
}

describe("START_DEVELOPMENT worker", () => {
  it("auto-generates and verifies LOW risk, then marks COMPLETED only on PASS", async () => {
    const { deps, generator, staticChecker, runner, approvalQueue, stateStore } = dependencies();
    const result = await processDevelopmentJob(job("LOW"), deps);
    expect(result.state).toBe("COMPLETED");
    expect(result.verification?.status).toBe("PASS");
    expect(generator.generate).toHaveBeenCalledOnce();
    expect(staticChecker.check).toHaveBeenCalledOnce();
    expect(runner.run).toHaveBeenCalledOnce();
    expect(approvalQueue.add).not.toHaveBeenCalled();
    expect((await stateStore.get("task-1"))?.state).toBe("COMPLETED");
  });

  it("does not claim LOW completion when Docker tests were skipped", async () => {
    const { deps, runner } = dependencies();
    runner.run.mockResolvedValue(testSkip);
    const result = await processDevelopmentJob(job("LOW"), deps);
    expect(result.state).toBe("VERIFICATION_PENDING");
    expect(result.verification?.status).toBe("SKIPPED");
    expect(result.verification?.tests.exitCode).toBeNull();
  });

  it("produces a reviewable diff and requires peer review for MEDIUM even when tests are skipped", async () => {
    const { deps, runner, stateStore } = dependencies();
    runner.run.mockResolvedValue(testSkip);
    const result = await processDevelopmentJob(job("MEDIUM"), deps);
    expect(result.state).toBe("PEER_REVIEW");
    expect(result.diff).toContain("diff --git a/src/module.ts b/src/module.ts");
    expect(result.diff).toContain("+export const value = 1;");
    expect(result.events.map((entry) => entry.type)).toContain("PEER_REVIEW_REQUIRED");
    expect((await stateStore.get("task-1"))?.state).toBe("PEER_REVIEW");
  });

  it("intercepts HIGH before generation or verification and enqueues the gate", async () => {
    const { deps, generator, staticChecker, runner, approvalQueue, stateStore } = dependencies();
    const work = job("HIGH", { selectedMitigations: ["HMAC"], riskScore: 90 });
    const result = await processDevelopmentJob(work, deps);
    expect(result.state).toBe("BLOCKED_APPROVAL");
    expect(result.gateJobId).toBe(approvalJobId("task-1"));
    expect(result.generatedCode).toBeUndefined();
    expect(result.verification).toBeUndefined();
    expect(generator.generate).not.toHaveBeenCalled();
    expect(staticChecker.check).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
    expect(approvalQueue.add).toHaveBeenCalledWith(HUMAN_APPROVAL_GATE, expect.objectContaining({ taskId: "task-1", riskTier: "HIGH", selectedMitigations: ["HMAC"], riskScore: 90 }), expect.objectContaining({ jobId: approvalJobId("task-1") }));
    expect(work.log).toHaveBeenCalledWith(expect.stringContaining("HIGH_RISK_INTERCEPTED"));
    expect((await stateStore.get("task-1"))?.state).toBe("BLOCKED_APPROVAL");
  });

  it("does not enqueue the same HIGH gate twice", async () => {
    const { deps, approvalQueue } = dependencies();
    await processDevelopmentJob(job("HIGH"), deps);
    await processDevelopmentJob(job("HIGH"), deps);
    expect(approvalQueue.add).toHaveBeenCalledOnce();
  });

  it("does not trust APPROVED supplied only in a job payload", async () => {
    const { deps, generator, approvalQueue } = dependencies();
    const result = await processDevelopmentJob(job("HIGH", { autonomyState: "APPROVED" }), deps);
    expect(result.state).toBe("BLOCKED_APPROVAL");
    expect(generator.generate).not.toHaveBeenCalled();
    expect(approvalQueue.add).toHaveBeenCalledOnce();
  });

  it("allows a persisted trusted approval and carries approved guardrails", async () => {
    const { deps, generator, approvalQueue, stateStore } = dependencies();
    await stateStore.set({ taskId: "task-1", state: "APPROVED", updatedAt: "now", approvedGuardrails: ["HMAC"] });
    const result = await processDevelopmentJob(job("HIGH", { selectedMitigations: ["idempotency"] }), deps);
    expect(result.state).toBe("COMPLETED");
    expect(generator.generate).toHaveBeenCalledWith(expect.objectContaining({ selectedMitigations: ["HMAC", "idempotency"] }));
    expect(approvalQueue.add).not.toHaveBeenCalled();
  });

  it("preserves a rejected HIGH task without generation", async () => {
    const { deps, generator, approvalQueue, stateStore } = dependencies();
    await stateStore.set({ taskId: "task-1", state: "REJECTED", updatedAt: "now" });
    const result = await processDevelopmentJob(job("HIGH"), deps);
    expect(result.state).toBe("REJECTED");
    expect(generator.generate).not.toHaveBeenCalled();
    expect(approvalQueue.add).not.toHaveBeenCalled();
  });

  it("records generation failures and rethrows for BullMQ retry", async () => {
    const { deps, generator, stateStore } = dependencies();
    generator.generate.mockRejectedValue(new Error("LLM unavailable"));
    await expect(processDevelopmentJob(job("LOW"), deps)).rejects.toThrow("LLM unavailable");
    expect((await stateStore.get("task-1"))?.state).toBe("FAILED");
    expect((await stateStore.get("task-1"))?.result?.error).toBe("LLM unavailable");
  });

  it("records a blocked state before a gate enqueue failure and retries safely", async () => {
    const { deps, approvalQueue, stateStore } = dependencies();
    approvalQueue.add.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(processDevelopmentJob(job("HIGH"), deps)).rejects.toThrow("Redis unavailable");
    expect((await stateStore.get("task-1"))?.state).toBe("BLOCKED_APPROVAL");
    expect((await stateStore.get("task-1"))?.result?.gateJobId).toBeUndefined();
    const retry = await processDevelopmentJob(job("HIGH"), deps);
    expect(retry.gateJobId).toBe(approvalJobId("task-1"));
    expect(approvalQueue.add).toHaveBeenCalledTimes(2);
  });

  it("marks LOW failed for verification failures and keeps MEDIUM in peer review", async () => {
    const low = dependencies();
    low.runner.run.mockResolvedValue({ ...testPass, status: "FAIL", exitCode: 1 });
    expect((await processDevelopmentJob(job("LOW"), low.deps)).state).toBe("FAILED");
    const medium = dependencies();
    medium.staticChecker.check.mockResolvedValue({ ...staticPass, status: "FAIL", findings: [{ rule: "unsafe", tool: "tree-sitter", severity: "ERROR", message: "unsafe" }] });
    expect((await processDevelopmentJob(job("MEDIUM"), medium.deps)).state).toBe("PEER_REVIEW");
    expect(medium.runner.run).not.toHaveBeenCalled();
  });

  it("rejects unsupported job names", async () => {
    const { deps } = dependencies();
    await expect(processDevelopmentJob({ ...job("LOW"), name: "OTHER" }, deps)).rejects.toThrow("Unsupported development job");
  });
});
