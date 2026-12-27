import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sessionHeaders, signedInAs } from "../auth/testSession";
import { POST as analyzePost } from "@/app/api/projects/analyze/route";
import { POST as analyzeStreamPost } from "@/app/api/projects/analyze/stream/route";
import { POST as approvePost } from "@/app/api/tasks/[id]/approve/route";
import { POST as rejectPost } from "@/app/api/tasks/[id]/reject/route";
import { GET as auditGet } from "@/app/api/projects/[id]/audit/route";
import { GET as handoffGet } from "@/app/api/tasks/[id]/handoff/route";
import { FileAuditLedgerStore } from "@lib/audit/store";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/taskRegistry";
import { FixtureTaskRepository } from "../governance/helpers";
import { setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

let auditDir: string;
const originalEnv = {
  GOVERNANCE_AUDIT_STORE: process.env.GOVERNANCE_AUDIT_STORE,
};

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function handoffRequest(taskId: string) {
  return handoffGet(new NextRequest(`http://localhost/api/tasks/${taskId}/handoff`), {
    params: Promise.resolve({ id: taskId }),
  });
}

describe("Phase 4 API routes integration (SSE analyze, handoff gate, audit)", () => {
  beforeEach(() => {
    signedInAs("security_reviewer", "sec.reviewer@acme.dev");
  });

  beforeEach(async () => {
    auditDir = await mkdtemp(path.join(tmpdir(), "raad-p4-routes-"));
    process.env.GOVERNANCE_AUDIT_STORE = "memory";
    clearAnalyzedGovernanceTasks(false);

    const ledger = new FileAuditLedgerStore({ filePath: path.join(auditDir, "audit-ledger.json") });
    const runtime: GovernanceRuntime = {
      tasks: new FixtureTaskRepository(),
      ledger,
      sideEffects: async () => ({
        enqueue: { attempted: false, queued: false, reason: "test-isolated" },
        state: { attempted: false, updated: false, reason: "test-isolated" },
        warnings: [],
      }),
      mode: "local-file",
      info: () => ({
        mode: "local-file",
        ledger: ledger.info,
        taskSource: "local-registry",
        note: "Isolated temporary file ledger for integration tests.",
      }),
    };
    setGovernanceRuntime(runtime);
  });

  afterEach(async () => {
    setGovernanceRuntime(null);
    if (originalEnv.GOVERNANCE_AUDIT_STORE !== undefined) process.env.GOVERNANCE_AUDIT_STORE = originalEnv.GOVERNANCE_AUDIT_STORE;
    else delete process.env.GOVERNANCE_AUDIT_STORE;
    clearAnalyzedGovernanceTasks(false);
    await rm(auditDir, { recursive: true, force: true });
  });

  it("streams SSE stage/result/done events on POST /api/projects/analyze/stream and registers tasks", async () => {
    const prompt =
      "Build a SaaS workspace app with JWT authentication, Stripe billing webhooks, and a public /health status endpoint.";

    const req = jsonRequest("http://localhost/api/projects/analyze/stream", {
      prompt,
      projectId: "proj-sse-test",
    });
    const res = await analyzeStreamPost(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const body = await res.text();
    expect(body).toContain("event: stage");
    expect(body).toContain("event: result");
    expect(body).toContain("event: done");

    const resultMatch = /event: result\ndata: ([^\n]+)/.exec(body);
    expect(resultMatch).toBeTruthy();
    const payload = JSON.parse(resultMatch![1]) as {
      projectId: string;
      components: Array<{ id: string; riskLevel: string; title: string }>;
    };
    expect(payload.projectId).toBe("proj-sse-test");
    expect(payload.components.length).toBeGreaterThanOrEqual(3);

    // Also verify SSE negotiation directly on POST /api/projects/analyze
    const sseNegotiated = await analyzePost(
      jsonRequest(
        "http://localhost/api/projects/analyze",
        { prompt, projectId: "proj-sse-accept" },
        { accept: "text/event-stream" },
      ),
    );
    expect(sseNegotiated.status).toBe(200);
    expect(sseNegotiated.headers.get("content-type")).toContain("text/event-stream");
  });

  it("hands off LOW tasks immediately and gates HIGH tasks until approved in the audit ledger", async () => {
    const prompt =
      "Build an internal tool with a /health status endpoint and JWT authentication with role-based access control.";

    const analyzeRes = await analyzePost(
      jsonRequest("http://localhost/api/projects/analyze", { prompt, projectId: "proj-handoff-gate" }),
    );
    expect(analyzeRes.status).toBe(200);
    const analyzed = (await analyzeRes.json()) as {
      projectId: string;
      components: Array<{ id: string; title: string; riskLevel: string }>;
    };

    const lowComp = analyzed.components.find((c) => c.riskLevel === "LOW");
    const highComp = analyzed.components.find((c) => c.riskLevel === "HIGH");
    expect(lowComp).toBeTruthy();
    expect(highComp).toBeTruthy();

    // 1. LOW risk handoff is available immediately (200 + prompt).
    const lowHandoffRes = await handoffRequest(lowComp!.id);
    expect(lowHandoffRes.status).toBe(200);
    const lowHandoff = (await lowHandoffRes.json()) as { prompt: string; tier: string; ready: boolean };
    expect(lowHandoff.ready).toBe(true);
    expect(lowHandoff.tier).toBe("LOW");
    expect(lowHandoff.prompt).toContain(lowComp!.title);

    // 2. HIGH risk handoff is locked server-side with 409 APPROVAL_REQUIRED.
    const highBlockedRes = await handoffRequest(highComp!.id);
    expect(highBlockedRes.status).toBe(409);
    const highBlocked = (await highBlockedRes.json()) as { code: string; tier: string; ready: boolean };
    expect(highBlocked.code).toBe("APPROVAL_REQUIRED");
    expect(highBlocked.tier).toBe("HIGH");
    expect(highBlocked.ready).toBe(false);

    // 3. Approve HIGH risk task via real /api/tasks/[id]/approve endpoint
    const highFull = analyzed.components.find((c) => c.id === highComp!.id) as {
      id: string;
      recommendedMitigations?: string[];
    };
    const approveRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/approve",
        {
          rationale: "Reviewed JWT threat model, RBAC boundaries, and signing key controls.",
          selectedMitigations: [highFull.recommendedMitigations![0]],
        },
        {
          ...sessionHeaders("security_reviewer", "sec.reviewer@acme.dev"),
        },
      ),
      { params: Promise.resolve({ id: highComp!.id }) },
    );
    expect(approveRes.status).toBe(200);
    const approvedBody = (await approveRes.json()) as {
      ok: boolean;
      entry: { entryHash: string; actorEmail: string; id: string };
    };
    expect(approvedBody.ok).toBe(true);
    expect(approvedBody.entry.entryHash).toMatch(/^[a-f0-9]{64}$/);

    // 4. Audit endpoint reports chain-verified status for this project
    const auditRes = await auditGet(
      new NextRequest(`http://localhost/api/projects/${analyzed.projectId}/audit`, {
        headers: {
          ...sessionHeaders("security_reviewer", "sec.reviewer@acme.dev"),
        },
      }),
      { params: Promise.resolve({ id: analyzed.projectId }) },
    );
    expect(auditRes.status).toBe(200);
    const auditData = (await auditRes.json()) as {
      ok: boolean;
      chain: { verified: boolean; checked: number };
      entries: unknown[];
    };
    expect(auditData.chain.verified).toBe(true);
    expect(auditData.entries.length).toBeGreaterThanOrEqual(1);

    // 5. HIGH risk handoff is now released with audit provenance (id + hash + rationale).
    const highHandoffRes = await handoffRequest(highComp!.id);
    expect(highHandoffRes.status).toBe(200);
    const highHandoff = (await highHandoffRes.json()) as { prompt: string; ready: boolean };
    expect(highHandoff.ready).toBe(true);
    expect(highHandoff.prompt).toContain(approvedBody.entry.entryHash);
    expect(highHandoff.prompt).toContain(approvedBody.entry.id);
    expect(highHandoff.prompt).toContain("Reviewed JWT threat model");
  });

  it("rejects HIGH risk task and keeps its handoff prompt locked", async () => {
    const analyzeRes = await analyzePost(
      jsonRequest("http://localhost/api/projects/analyze", {
        prompt: "Build an app with Stripe billing webhooks and a simple /health route.",
        projectId: "proj-reject-gate",
      }),
    );
    const analyzed = (await analyzeRes.json()) as {
      projectId: string;
      components: Array<{ id: string; title: string; riskLevel: string }>;
    };
    const highComp = analyzed.components.find((c) => c.riskLevel === "HIGH")!;

    // Reject HIGH task -> handoff stays locked (409 APPROVAL_REQUIRED).
    const rejectRes = await rejectPost(
      jsonRequest(
        "http://localhost/api/tasks/reject",
        { rationale: "Webhook secret rotation design rejected until audited." },
        sessionHeaders("security_reviewer", "sec.reviewer@acme.dev"),
      ),
      { params: Promise.resolve({ id: highComp.id }) },
    );
    expect(rejectRes.status).toBe(200);

    const rejectedHandoffRes = await handoffRequest(highComp.id);
    expect(rejectedHandoffRes.status).toBe(409);
    expect(((await rejectedHandoffRes.json()) as { code: string }).code).toBe("APPROVAL_REQUIRED");
  });
});
