// Phase 5 canonical end-to-end flow, exercised in-process through the REAL
// Next.js route handlers (no mocks of application logic):
//
//   1. analyze            POST /api/projects/analyze (+ SSE variant)
//   2. risk tiers         LOW / MEDIUM / HIGH components returned
//   3. HIGH gate          execute -> 409 HUMAN_APPROVAL_REQUIRED
//   4. approve            developer -> 403, no mitigation -> 400,
//                         reviewer + mitigation + rationale -> 200
//   5. audit chain        GET /api/projects/[id]/audit -> verified=true
//   6. execute            HIGH now runs, provenance hash matches the entry
//   7. VCS status         graceful GITHUB_TOKEN_MISSING (never silent)
//
// This is the deterministic counterpart of the Playwright specs in `e2e/`
// (which drive the same flow over HTTP / in a browser when available).
// Sandbox honesty: with SANDBOX_MODE=offline + SEMGREP_ENABLED=false the
// execution's sandbox tests are SKIPPED — asserted explicitly below,
// never reported as PASS.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sessionHeaders, signedInAs, signedOut } from "../auth/testSession";
import { POST as analyzePost } from "@/app/api/projects/analyze/route";
import { POST as analyzeStreamPost } from "@/app/api/projects/analyze/stream/route";
import { GET as auditGet } from "@/app/api/projects/[id]/audit/route";
import { POST as approvePost } from "@/app/api/tasks/[id]/approve/route";
import { POST as executePost } from "@/app/api/tasks/[id]/execute/route";
import { GET as vcsStatusGet } from "@/app/api/vcs/status/route";
import { POST as vcsPrPost } from "@/app/api/vcs/pull-request/route";
import { FileAuditLedgerStore } from "@lib/audit/store";
import { clearCachedTaskExecutions } from "@lib/autonomy/artifactCache";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/demoCatalog";
import { setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { DemoTaskRepository } from "@lib/governance/tasks";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const PROMPT =
  "Build a SaaS workspace app with JWT authentication, Stripe billing webhooks, a public /health status endpoint, and user profile CRUD pages.";

let auditDir: string;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ["GOVERNANCE_AUDIT_STORE", "GITHUB_TOKEN", "GITHUB_REPO", "OPENAI_API_KEY", "SANDBOX_MODE", "SEMGREP_ENABLED"] as const;

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

interface AnalyzedComponent {
  id: string;
  riskLevel: string;
  recommendedMitigations?: string[];
}
interface AnalyzeBody {
  projectId: string;
  components: AnalyzedComponent[];
  riskTier: string;
}

beforeEach(async () => {
  signedInAs("security_reviewer");
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  process.env.GOVERNANCE_AUDIT_STORE = "memory";
  process.env.SANDBOX_MODE = "offline";
  process.env.SEMGREP_ENABLED = "false";
  await resetRateLimitsForTests();
  auditDir = await mkdtemp(path.join(tmpdir(), "raad-p5-e2e-"));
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
      mode: "local-file" as const,
      ledger: ledger.info,
      taskSource: "demo-catalog" as const,
      note: "Isolated temporary file ledger for E2E tests.",
    }),
  };
  setGovernanceRuntime(runtime);
});

afterEach(async () => {
  setGovernanceRuntime(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await resetRateLimitsForTests();
  clearAnalyzedGovernanceTasks(false);
  clearCachedTaskExecutions();
  await rm(auditDir, { recursive: true, force: true });
});

async function analyze(projectId: string): Promise<AnalyzeBody> {
  const res = await analyzePost(jsonRequest("http://localhost/api/projects/analyze", { prompt: PROMPT, projectId }));
  expect(res.status).toBe(200);
  return (await res.json()) as AnalyzeBody;
}

describe("Phase 5 end-to-end flow (analyze -> tiers -> gate -> approve -> audit -> execute -> VCS)", () => {
  it("complete 5-step flow with negative paths", async () => {
    // 1) Analyze + 2) risk tiers ------------------------------------------------
    const analyzed = await analyze("e2e-project-full");
    const tiers = new Set(analyzed.components.map((c) => c.riskLevel));
    expect(tiers.has("HIGH")).toBe(true);
    expect(tiers.has("LOW")).toBe(true);
    expect(analyzed.riskTier).toBe("HIGH");

    const high = analyzed.components.find((c) => c.riskLevel === "HIGH")!;
    const low = analyzed.components.find((c) => c.riskLevel === "LOW")!;
    expect(high.recommendedMitigations?.length).toBeGreaterThan(0);

    // 3) HIGH gate: execute before approval -> 409 -------------------------------
    const blockedRes = await executePost(
      jsonRequest("http://localhost/api/tasks/x/execute", { projectId: analyzed.projectId }),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(blockedRes.status).toBe(409);
    expect(((await blockedRes.json()) as { code: string }).code).toBe("HUMAN_APPROVAL_REQUIRED");

    // Negative: developer cannot approve -> 403 ---------------------------------
    const devRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/x/approve",
        {
          rationale: "As the developer I reviewed the auth threat model carefully.",
          selectedMitigations: [high.recommendedMitigations![0]],
        },
        sessionHeaders("developer"),
      ),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(devRes.status).toBe(403);
    expect(((await devRes.json()) as { code: string }).code).toBe("FORBIDDEN");

    // Negative: approve without any mitigation -> 400 ---------------------------
    const noMitigationRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/x/approve",
        { rationale: "Threat model reviewed with the security team.", selectedMitigations: [] },
        sessionHeaders("security_reviewer"),
      ),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(noMitigationRes.status).toBe(400);
    expect(((await noMitigationRes.json()) as { code: string }).code).toBe("MITIGATION_REQUIRED");

    // 4) Approve with mitigation + rationale ------------------------------------
    const approveRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/x/approve",
        {
          rationale: "Reviewed JWT/signing-key threat model; controls acknowledged before build.",
          selectedMitigations: [high.recommendedMitigations![0]],
        },
        sessionHeaders("security_reviewer"),
      ),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as {
      ok: boolean;
      entry: { entryHash: string; rationale: string };
      chain: { verified: boolean };
    };
    expect(approved.ok).toBe(true);
    expect(approved.entry.entryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(approved.chain.verified).toBe(true);

    // 5) Audit chain verified through the real audit route ---------------------
    const auditRes = await auditGet(
      new NextRequest(`http://localhost/api/projects/${analyzed.projectId}/audit`, { headers: sessionHeaders("security_reviewer") }),
      { params: Promise.resolve({ id: analyzed.projectId }) },
    );
    expect(auditRes.status).toBe(200);
    const audit = (await auditRes.json()) as {
      chain: { verified: boolean; headHash: string | null };
      entries: Array<{ entryHash: string; rationale: string }>;
    };
    expect(audit.chain.verified).toBe(true);
    expect(audit.chain.headHash).toBe(approved.entry.entryHash);
    expect(audit.entries[0].rationale).toBe(approved.entry.rationale);

    // 6) Execute the approved HIGH task -----------------------------------------
    const execRes = await executePost(
      jsonRequest("http://localhost/api/tasks/x/execute", { projectId: analyzed.projectId }),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(execRes.status).toBe(200);
    const exec = (await execRes.json()) as {
      ok: boolean;
      approvalStatus: string;
      approvalEntryHash?: string;
      generatedCode?: { files: unknown[] };
      verification: { status: string; tests: { status: string } };
    };
    expect(exec.ok).toBe(true);
    expect(exec.approvalStatus).toBe("APPROVED");
    expect(exec.approvalEntryHash).toBe(approved.entry.entryHash);
    expect(exec.generatedCode?.files.length).toBeGreaterThan(0);
    // Honest sandbox reporting: Docker is off (SANDBOX_MODE=offline), so the
    // generated tests are SKIPPED — never a fabricated PASS.
    expect(exec.verification.tests.status).toBe("SKIPPED");

    // LOW executes immediately without any approval (contrast path)
    const lowRes = await executePost(
      jsonRequest("http://localhost/api/tasks/x/execute", { projectId: analyzed.projectId }),
      { params: Promise.resolve({ id: low.id }) },
    );
    expect(lowRes.status).toBe(200);

    // 7) VCS status: graceful missing-token behaviour ---------------------------
    const vcsRes = await vcsStatusGet(new NextRequest("http://localhost/api/vcs/status"));
    expect(vcsRes.status).toBe(200);
    const vcs = (await vcsRes.json()) as { githubConfigured: boolean; reason: string | null };
    expect(vcs.githubConfigured).toBe(false);
    expect(vcs.reason).toMatch(/GITHUB_TOKEN/);

    const prRes = await vcsPrPost(
      jsonRequest("http://localhost/api/vcs/pull-request", {
        taskId: high.id,
        projectId: analyzed.projectId,
        owner: "acme",
        repo: "demo",
      }),
    );
    expect(prRes.status).toBe(200); // explicit graceful domain response
    const pr = (await prRes.json()) as { ok: boolean; status: string; code?: string };
    expect(pr.ok).toBe(false);
    expect(pr.status).toBe("missing_token");
    expect(pr.code).toBe("GITHUB_TOKEN_MISSING");
  });

  it("streams the same analysis over SSE (stage/result/done)", async () => {
    const res = await analyzeStreamPost(
      jsonRequest("http://localhost/api/projects/analyze/stream", { prompt: PROMPT, projectId: "e2e-project-sse" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("event: stage");
    expect(body).toContain("event: result");
    expect(body).toContain("event: done");
    const match = /event: result\ndata: ([^\n]+)/.exec(body);
    expect(match).toBeTruthy();
    const payload = JSON.parse(match![1]) as AnalyzeBody;
    expect(payload.projectId).toBe("e2e-project-sse");
    expect(payload.components.some((c) => c.riskLevel === "HIGH")).toBe(true);
  });

  it("anonymous approval is rejected (401) and unknown tasks are 404", async () => {
    const analyzed = await analyze("e2e-project-negatives");
    const high = analyzed.components.find((c) => c.riskLevel === "HIGH")!;
    signedOut();
    const anonRes = await approvePost(
      jsonRequest("http://localhost/api/tasks/x/approve", {
        rationale: "Trying to approve without any identity at all.",
        selectedMitigations: [high.recommendedMitigations![0]],
      }),
      { params: Promise.resolve({ id: high.id }) },
    );
    expect(anonRes.status).toBe(401);

    const missingRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/x/approve",
        {
          rationale: "Approving a task that does not exist in any registry.",
          selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
        },
        sessionHeaders("security_reviewer"),
      ),
      { params: Promise.resolve({ id: "no-such-task-e2e" }) },
    );
    expect(missingRes.status).toBe(404);
  });
});
