// Phase 5 hardening, exercised through the real route handlers:
//   * Zod validation on POST /api/tasks/[id]/approve (400 INVALID_INPUT)
//   * rate limiting -> 429 RATE_LIMITED on analyze + tasks routes
//   * GET /api/health shape + no secret leakage
//   * audit-ledger tamper detection through GET /api/projects/[id]/audit
//   * security headers/CSP exported by next.config.ts
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sessionHeaders, signedInAs, signedOut } from "../auth/testSession";
import { POST as analyzePost } from "@/app/api/projects/analyze/route";
import { GET as healthGet } from "@/app/api/health/route";
import { GET as auditGet } from "@/app/api/projects/[id]/audit/route";
import { POST as approvePost } from "@/app/api/tasks/[id]/approve/route";
import { FileAuditLedgerStore } from "@lib/audit/store";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/taskRegistry";
import { FixtureTaskRepository } from "../governance/helpers";
import { createLocalProjectRepository } from "@lib/governance/projects";
import { setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import nextConfig from "../../next.config";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const ENV_KEYS = [
  "RATE_LIMIT_ANALYZE_PER_MINUTE",
  "RATE_LIMIT_TASKS_PER_MINUTE",
  "RATE_LIMIT_TRUST_PROXY_HEADERS",
  "RATE_LIMIT_ENABLED",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AI_PROVIDER",
  "REDIS_URL",
  "DATABASE_URL",
  "GOVERNANCE_AUDIT_STORE",
] as const;

let auditDir: string;
let ledgerPath: string;
const savedEnv: Record<string, string | undefined> = {};

function makeRuntime(ledgerPathArg: string): GovernanceRuntime {
  const ledger = new FileAuditLedgerStore({ filePath: ledgerPathArg });
  return {
    tasks: new FixtureTaskRepository(),
    ledger,
    sideEffects: async () => ({
      enqueue: { attempted: false, queued: false, reason: "test-isolated" },
      state: { attempted: false, updated: false, reason: "test-isolated" },
      warnings: [],
    }),
    mode: "local-file",
    // Phase P1: an isolated in-memory project store, so a project analyzed by a
    // previous test run in `.governance/projects.json` can never make the next
    // run answer 409 ALREADY_ANALYZED.
    projects: createLocalProjectRepository({ env: { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" } }),
    info: () => ({
      mode: "local-file" as const,
      ledger: ledger.info,
      taskSource: "local-registry" as const,
      note: "Isolated temporary file ledger for hardening tests.",
    }),
  };
}

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === null ? "" : JSON.stringify(body),
  });
}

const REVIEWER = sessionHeaders("security_reviewer");

beforeEach(async () => {
  signedInAs("security_reviewer");
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  await resetRateLimitsForTests();
  auditDir = await mkdtemp(path.join(tmpdir(), "raad-p5-hardening-"));
  ledgerPath = path.join(auditDir, "audit-ledger.json");
  clearAnalyzedGovernanceTasks(false);
  setGovernanceRuntime(makeRuntime(ledgerPath));
});

afterEach(async () => {
  setGovernanceRuntime(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await resetRateLimitsForTests();
  clearAnalyzedGovernanceTasks(false);
  await rm(auditDir, { recursive: true, force: true });
});

describe("POST /api/tasks/[id]/approve — Zod validation", () => {
  // The approve route shares the tasks validation contract (400 INVALID_INPUT /
  // 400 INVALID_JSON) previously exercised through the removed execute route.
  const headers = { "x-actor-email": "reviewer@example.com", "x-actor-role": "security_reviewer" };

  it("rejects invalid field types with 400 and Zod issues", async () => {
    const res = await approvePost(
      jsonRequest("http://localhost/api/tasks/task-x/approve", { rationale: 42, selectedMitigations: "nope" }, headers),
      { params: Promise.resolve({ id: "task-x" }) },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: string[] };
    expect(body.error).toBe("Invalid request");
    expect(body.issues.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects malformed JSON with 400 Invalid JSON body", async () => {
    const bad = new NextRequest("http://localhost/api/tasks/task-x/approve", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{not json",
    });
    const res = await approvePost(bad, { params: Promise.resolve({ id: "task-x" }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("Invalid JSON body");
  });

  it("rejects an over-long rationale with 400", async () => {
    const res = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/task-x/approve",
        { rationale: "x".repeat(20_001), selectedMitigations: ["Verify raw-body webhook HMAC signatures"] },
        headers,
      ),
      { params: Promise.resolve({ id: "task-x" }) },
    );
    expect(res.status).toBe(400);
  });
});

describe("rate limiting -> 429 RATE_LIMITED", () => {
  it("limits POST /api/projects/analyze per client IP", async () => {
    process.env.RATE_LIMIT_TRUST_PROXY_HEADERS = "true";
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "2";
    const ip = { "x-forwarded-for": "203.0.113.10" };
    // Phase P1: a project is analyzed once, so each call targets its own id
    // (this test is about the rate limiter, not about re-analysis).
    let call = 0;
    const runId = Date.now().toString(36);
    const body = () => ({
      prompt: "Build an app with JWT authentication and a /health route.",
      projectId: `rl-proj-${runId}-${++call}`,
    });
    expect((await analyzePost(jsonRequest("http://localhost/api/projects/analyze", body(), ip))).status).toBe(200);
    expect((await analyzePost(jsonRequest("http://localhost/api/projects/analyze", body(), ip))).status).toBe(200);
    const third = await analyzePost(jsonRequest("http://localhost/api/projects/analyze", body(), ip));
    expect(third.status).toBe(429);
    const payload = (await third.json()) as { code: string; retryAfterSeconds: number };
    expect(payload.code).toBe("RATE_LIMITED");
    expect(payload.retryAfterSeconds).toBeGreaterThan(0);
    expect(third.headers.get("retry-after")).toBeTruthy();
    expect(third.headers.get("x-ratelimit-limit")).toBe("2");
    // A different client IP has its own bucket.
    const other = await analyzePost(
      jsonRequest("http://localhost/api/projects/analyze", body(), { "x-forwarded-for": "203.0.113.11" }),
    );
    expect(other.status).toBe(200);
  });

  it("limits POST /api/tasks/[id]/approve per client IP", async () => {
    process.env.RATE_LIMIT_TRUST_PROXY_HEADERS = "true";
    process.env.RATE_LIMIT_TASKS_PER_MINUTE = "2";
    const headers = { ...REVIEWER, "x-forwarded-for": "203.0.113.20" };
    const body = {
      rationale: "Reviewed the payment webhook threat model and controls.",
      selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
    };
    const call = () =>
      approvePost(jsonRequest("http://localhost/api/tasks/payment-integration/approve", body, headers), {
        params: Promise.resolve({ id: "payment-integration" }),
      });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const third = await call();
    expect(third.status).toBe(429);
    expect(((await third.json()) as { code: string }).code).toBe("RATE_LIMITED");
  });
});

describe("GET /api/health", () => {
  it("reports liveness + dependency checks without leaking secrets", async () => {
    process.env.OPENAI_API_KEY = "super-secret-token-value-for-test";
    process.env.AI_PROVIDER = "openai";
    delete process.env.ANTHROPIC_API_KEY;
    const res = await healthGet();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("super-secret-token-value-for-test");
    const body = JSON.parse(text) as {
      status: string;
      version: string;
      checks: {
        persistence: { mode: string; ledgerKind: string };
        redis: string;
        database: string;
        ai: { configured: boolean; provider: string; model: string };
        rateLimit: { store: string };
      };
    };
    expect(body.status).toBe("degraded"); // local-file fallback, documented
    expect(body.version).toBeTruthy();
    expect(body.checks.persistence.mode).toBe("local-file");
    expect(body.checks.persistence.ledgerKind).toBe("file");
    expect(body.checks.redis).toBe("not_configured");
    expect(body.checks.ai.configured).toBe(true);
    expect(body.checks.ai.provider).toBe("openai");
    expect(body.checks.rateLimit.store).toBe("memory");
  });
});

describe("audit ledger tamper detection through the real routes", () => {
  it("reports chain.verified=false after the ledger file is tampered with (fresh store = restart)", async () => {
    const approveRes = await approvePost(
      jsonRequest(
        "http://localhost/api/tasks/payment-integration/approve",
        {
          rationale: "Reviewed the payment webhook threat model and controls.",
          selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
        },
        REVIEWER,
      ),
      { params: Promise.resolve({ id: "payment-integration" }) },
    );
    expect(approveRes.status).toBe(200);

    const audit = async () =>
      auditGet(
        new NextRequest("http://localhost/api/projects/demo-project/audit", { headers: REVIEWER }),
        { params: Promise.resolve({ id: "demo-project" }) },
      );
    const before = (await (await audit()).json()) as { chain: { verified: boolean }; entries: unknown[] };
    expect(before.chain.verified).toBe(true);
    expect(before.entries.length).toBe(1);

    // Tamper: rewrite a recorded rationale without fixing the hash chain.
    const raw = JSON.parse(await readFile(ledgerPath, "utf8")) as { entries: Array<Record<string, unknown>> };
    raw.entries[0].rationale = "TAMPERED — decision rewritten after the fact";
    await writeFile(ledgerPath, JSON.stringify(raw, null, 2), "utf8");

    // A restarted process would load the file fresh; simulate that with a new
    // store instance behind the same runtime seam, then re-read via the route.
    setGovernanceRuntime(makeRuntime(ledgerPath));
    const afterRes = await audit();
    expect(afterRes.status).toBe(200);
    const after = (await afterRes.json()) as { chain: { verified: boolean; checked: number } };
    expect(after.chain.verified).toBe(false);
    expect(after.chain.checked).toBeGreaterThanOrEqual(1);
  });
});

describe("security headers (next.config)", () => {
  it("exports CSP + baseline headers for all paths", async () => {
    const rules = await nextConfig.headers!();
    expect(rules.length).toBeGreaterThan(0);
    const all = Object.fromEntries(rules.flatMap((r) => r.headers.map((h) => [h.key, h.value])));
    expect(all["X-Content-Type-Options"]).toBe("nosniff");
    expect(all["X-Frame-Options"]).toBe("DENY");
    expect(all["Referrer-Policy"]).toBeTruthy();
    const csp = all["Content-Security-Policy"];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // No third-party script hosts: the Monaco CDN allowance was removed in
    // finalization together with the editor itself.
    expect(csp).not.toContain("jsdelivr");
    expect(csp).not.toContain("https://");
  });
});
