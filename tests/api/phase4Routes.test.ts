import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sessionHeaders, signedInAs } from "../auth/testSession";
import { POST as analyzePost } from "@/app/api/projects/analyze/route";
import { POST as analyzeStreamPost } from "@/app/api/projects/analyze/stream/route";
import { POST as executePost } from "@/app/api/tasks/[id]/execute/route";
import { POST as approvePost } from "@/app/api/tasks/[id]/approve/route";
import { POST as rejectPost } from "@/app/api/tasks/[id]/reject/route";
import { GET as auditGet } from "@/app/api/projects/[id]/audit/route";
import { GET as vcsStatusGet } from "@/app/api/vcs/status/route";
import { POST as vcsPrPost } from "@/app/api/vcs/pull-request/route";
import { FileAuditLedgerStore } from "@lib/audit/store";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/demoCatalog";
import { setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { DemoTaskRepository } from "@lib/governance/tasks";
import { clearCachedTaskExecutions } from "@lib/autonomy/artifactCache";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

let auditDir: string;
const originalEnv = {
  GOVERNANCE_AUDIT_STORE: process.env.GOVERNANCE_AUDIT_STORE,
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  GITHUB_REPO: process.env.GITHUB_REPO,
  GITHUB_OWNER: process.env.GITHUB_OWNER,
};

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("Phase 4 API routes integration (SSE analyze, execute gate, VCS, audit)", () => {
  beforeEach(() => {
    signedInAs("security_reviewer", "sec.reviewer@acme.dev");
  });

  beforeEach(async () => {
    auditDir = await mkdtemp(path.join(tmpdir(), "raad-p4-routes-"));
    process.env.GOVERNANCE_AUDIT_STORE = "memory";
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_REPO;
    delete process.env.GITHUB_OWNER;
    clearAnalyzedGovernanceTasks(false);
    clearCachedTaskExecutions();

    const ledger = new FileAuditLedgerStore({ filePath: path.join(auditDir, "audit-ledger.json") });
    const runtime: GovernanceRuntime = {
      tasks: new DemoTaskRepository(),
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
        taskSource: "demo-catalog",
        note: "Isolated temporary file ledger for integration tests.",
      }),
    };
    setGovernanceRuntime(runtime);
  });

  afterEach(async () => {
    setGovernanceRuntime(null);
    if (originalEnv.GOVERNANCE_AUDIT_STORE !== undefined) process.env.GOVERNANCE_AUDIT_STORE = originalEnv.GOVERNANCE_AUDIT_STORE;
    else delete process.env.GOVERNANCE_AUDIT_STORE;
    if (originalEnv.GITHUB_TOKEN !== undefined) process.env.GITHUB_TOKEN = originalEnv.GITHUB_TOKEN;
    else delete process.env.GITHUB_TOKEN;
    if (originalEnv.GITHUB_REPO !== undefined) process.env.GITHUB_REPO = originalEnv.GITHUB_REPO;
    else delete process.env.GITHUB_REPO;
    if (originalEnv.GITHUB_OWNER !== undefined) process.env.GITHUB_OWNER = originalEnv.GITHUB_OWNER;
    else delete process.env.GITHUB_OWNER;
    clearAnalyzedGovernanceTasks(false);
    clearCachedTaskExecutions();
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

  it("executes LOW risk tasks immediately and blocks HIGH risk tasks until approved in the audit ledger", async () => {
    const prompt =
      "Build an internal tool with a /health status endpoint and JWT authentication with role-based access control.";

    const analyzeRes = await analyzePost(
      jsonRequest("http://localhost/api/projects/analyze", { prompt, projectId: "proj-exec-gate" }),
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

    // 1. LOW risk executes immediately (200 + generatedCode + diff + verification)
    const lowExecRes = await executePost(
      jsonRequest("http://localhost/api/tasks/execute", {
        taskId: lowComp!.id,
        projectId: analyzed.projectId,
      }),
      { params: Promise.resolve({ id: lowComp!.id }) },
    );
    expect(lowExecRes.status).toBe(200);
    const lowExec = (await lowExecRes.json()) as {
      ok: boolean;
      blocked: boolean;
      generatedCode: { files: unknown[] };
      diff: string;
      verification: { status: string };
    };
    expect(lowExec.ok).toBe(true);
    expect(lowExec.blocked).toBe(false);
    expect(lowExec.generatedCode.files.length).toBeGreaterThan(0);
    expect(lowExec.diff.length).toBeGreaterThan(0);

    // 2. HIGH risk is blocked server-side with 409 HUMAN_APPROVAL_REQUIRED
    const highBlockedRes = await executePost(
      jsonRequest("http://localhost/api/tasks/execute", {
        taskId: highComp!.id,
        projectId: analyzed.projectId,
      }),
      { params: Promise.resolve({ id: highComp!.id }) },
    );
    expect(highBlockedRes.status).toBe(409);
    const highBlocked = (await highBlockedRes.json()) as { ok: boolean; blocked: boolean; code: string };
    expect(highBlocked.ok).toBe(false);
    expect(highBlocked.blocked).toBe(true);
    expect(highBlocked.code).toBe("HUMAN_APPROVAL_REQUIRED");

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
      entry: { entryHash: string; actorEmail: string };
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

    // 5. HIGH risk task now executes and returns generated code + diff + audit provenance
    const highExecRes = await executePost(
      jsonRequest("http://localhost/api/tasks/execute", {
        taskId: highComp!.id,
        projectId: analyzed.projectId,
      }),
      { params: Promise.resolve({ id: highComp!.id }) },
    );
    expect(highExecRes.status).toBe(200);
    const highExec = (await highExecRes.json()) as {
      ok: boolean;
      blocked: boolean;
      approvalStatus: string;
      approvalEntryHash?: string;
    };
    expect(highExec.ok).toBe(true);
    expect(highExec.blocked).toBe(false);
    expect(highExec.approvalStatus).toBe("APPROVED");
    expect(highExec.approvalEntryHash).toBe(approvedBody.entry.entryHash);
  });

  it("rejects HIGH risk task and enforces server-side audit gate on execute and VCS PR routes", async () => {
    const analyzeRes = await analyzePost(
      jsonRequest("http://localhost/api/projects/analyze", {
        prompt: "Build an app with Stripe billing webhooks and a simple /health route.",
        projectId: "proj-vcs-gate",
      }),
    );
    const analyzed = (await analyzeRes.json()) as {
      projectId: string;
      components: Array<{ id: string; title: string; riskLevel: string }>;
    };
    const lowComp = analyzed.components.find((c) => c.riskLevel === "LOW")!;
    const highComp = analyzed.components.find((c) => c.riskLevel === "HIGH")!;

    // VCS status reports clearly when GITHUB_TOKEN is missing
    const statusRes = await vcsStatusGet(new NextRequest("http://localhost/api/vcs/status"));
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { githubConfigured: boolean; reason: string };
    expect(statusBody.githubConfigured).toBe(false);
    expect(statusBody.reason).toMatch(/GITHUB_TOKEN/i);

    // Spoofed client approvalStatus: "APPROVED" on HIGH risk PR is rejected server-side with 409
    const spoofedPrRes = await vcsPrPost(
      jsonRequest("http://localhost/api/vcs/pull-request", {
        taskId: highComp.id,
        projectId: analyzed.projectId,
        title: highComp.title,
        riskTier: "HIGH",
        approvalStatus: "APPROVED", // spoofed by client without audit ledger entry!
        owner: "acme",
        repo: "demo",
      }),
    );
    expect(spoofedPrRes.status).toBe(409);
    const spoofedBody = (await spoofedPrRes.json()) as { ok: boolean; code: string };
    expect(spoofedBody.ok).toBe(false);
    expect(spoofedBody.code).toBe("HUMAN_APPROVAL_REQUIRED");

    // LOW risk PR request without GITHUB_TOKEN fails gracefully with explicit GITHUB_TOKEN_MISSING
    const missingTokenPrRes = await vcsPrPost(
      jsonRequest("http://localhost/api/vcs/pull-request", {
        taskId: lowComp.id,
        projectId: analyzed.projectId,
        title: lowComp.title,
        riskTier: "LOW",
        owner: "acme",
        repo: "demo",
      }),
    );
    if (missingTokenPrRes.status !== 200) console.log("PR ERR:", await missingTokenPrRes.clone().json());
    expect(missingTokenPrRes.status).toBe(200);
    const missingTokenBody = (await missingTokenPrRes.json()) as {
      ok: boolean;
      status: string;
      code: string;
      githubConfigured: boolean;
    };
    expect(missingTokenBody.ok).toBe(false);
    expect(missingTokenBody.status).toBe("missing_token");
    expect(missingTokenBody.code).toBe("GITHUB_TOKEN_MISSING");
    expect(missingTokenBody.githubConfigured).toBe(false);

    // Reject HIGH task -> execute returns 409 TASK_REJECTED and PR returns 409 TASK_REJECTED
    const rejectRes = await rejectPost(
      jsonRequest(
        "http://localhost/api/tasks/reject",
        { rationale: "Webhook secret rotation design rejected until audited." },
        sessionHeaders("security_reviewer", "sec.reviewer@acme.dev"),
      ),
      { params: Promise.resolve({ id: highComp.id }) },
    );
    expect(rejectRes.status).toBe(200);

    const rejectedExecRes = await executePost(
      jsonRequest("http://localhost/api/tasks/execute", {
        taskId: highComp.id,
        projectId: analyzed.projectId,
      }),
      { params: Promise.resolve({ id: highComp.id }) },
    );
    expect(rejectedExecRes.status).toBe(409);
    expect(((await rejectedExecRes.json()) as { code: string }).code).toBe("TASK_REJECTED");

    const rejectedPrRes = await vcsPrPost(
      jsonRequest("http://localhost/api/vcs/pull-request", {
        taskId: highComp.id,
        projectId: analyzed.projectId,
        title: highComp.title,
        riskTier: "HIGH",
        owner: "acme",
        repo: "demo",
      }),
    );
    expect(rejectedPrRes.status).toBe(409);
    expect(((await rejectedPrRes.json()) as { code: string }).code).toBe("TASK_REJECTED");
  });
});
