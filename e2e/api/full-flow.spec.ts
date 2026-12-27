// E2E (API project): the full flow over real HTTP against the test server
// started by playwright.config.ts (NODE_ENV=test + ALLOW_MOCK_AI=true, so
// decomposition/handoff use the deterministic test mock).
//
//   analyze -> risk tiers -> HIGH gate (handoff 409) -> developer denied (403) ->
//   approve without mitigation (400) -> approve with mitigation + rationale ->
//   audit chain verified -> HIGH handoff released with provenance hash ->
//   removed routes (execute, VCS) 404
//
// Each test uses its own `x-forwarded-for` bucket (the test server enables
// RATE_LIMIT_TRUST_PROXY_HEADERS) and its own projectId, so tests are
// independent of execution order.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { authHeaders, developerCookie, SEEDED_ACCOUNTS, signInCookie } from "./session";

const PROMPT =
  "Build a SaaS workspace app with JWT authentication, Stripe billing webhooks, a public /health status endpoint, and user profile CRUD pages.";

// Phase 6: identity comes from a real session cookie (no x-actor-* headers).
// Filled in by beforeAll below from the seeded accounts.
let REVIEWER: Record<string, string> = {};
let DEVELOPER: Record<string, string> = {};

test.beforeAll(async () => {
  REVIEWER = authHeaders(await signInCookie(SEEDED_ACCOUNTS.reviewer.email, SEEDED_ACCOUNTS.reviewer.password));
  DEVELOPER = authHeaders(await developerCookie());
});

let ipCounter = 0;
function clientIp(): Record<string, string> {
  ipCounter += 1;
  return { "x-forwarded-for": `203.0.113.${10 + ipCounter}` };
}

// Phase P1: a project is analyzed exactly once, so ids are unique per run
// (a re-run against the same database must not hit 409 ALREADY_ANALYZED).
const RUN_ID = Date.now().toString(36);
function projectIdFor(label: string): string {
  return `e2e-${label}-${RUN_ID}`;
}

interface Component {
  id: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  recommendedMitigations?: string[];
}
interface AnalyzeResponse {
  projectId: string;
  riskTier: string;
  components: Component[];
}

async function analyze(request: APIRequestContext, projectId: string): Promise<AnalyzeResponse> {
  const res = await request.post("/api/projects/analyze", {
    data: { prompt: PROMPT, projectId },
    headers: clientIp(),
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as AnalyzeResponse;
}

test("full flow: analyze -> tiers -> HIGH gate -> approve -> audit verified -> handoff released -> removed routes 404", async ({ request }) => {
  // 1) Analyze + 2) risk tiers
  const analyzed = await analyze(request, projectIdFor("api-full"));
  const tiers = new Set(analyzed.components.map((c) => c.riskLevel));
  expect(tiers.has("HIGH")).toBe(true);
  expect(tiers.has("LOW")).toBe(true);
  expect(analyzed.riskTier).toBe("HIGH");

  const high = analyzed.components.find((c) => c.riskLevel === "HIGH")!;
  const mitigation = high.recommendedMitigations![0];
  expect(mitigation).toBeTruthy();

  // 3) HIGH gate: handoff before approval -> 409 APPROVAL_REQUIRED
  const blocked = await request.get(`/api/tasks/${high.id}/handoff`, { headers: clientIp() });
  expect(blocked.status()).toBe(409);
  expect(((await blocked.json()) as { code: string }).code).toBe("APPROVAL_REQUIRED");

  // Negative: developer role cannot approve -> 403 FORBIDDEN
  const dev = await request.post(`/api/tasks/${high.id}/approve`, {
    data: {
      rationale: "As the developer I reviewed the auth threat model carefully.",
      selectedMitigations: [mitigation],
    },
    headers: { ...DEVELOPER, ...clientIp() },
  });
  expect(dev.status()).toBe(403);
  expect(((await dev.json()) as { code: string }).code).toBe("FORBIDDEN");

  // Negative: approve without mitigation -> 400 MITIGATION_REQUIRED
  const noMitigation = await request.post(`/api/tasks/${high.id}/approve`, {
    data: { rationale: "Threat model reviewed with the security team.", selectedMitigations: [] },
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(noMitigation.status()).toBe(400);
  expect(((await noMitigation.json()) as { code: string }).code).toBe("MITIGATION_REQUIRED");

  // 4) Approve with mitigation + rationale
  const approve = await request.post(`/api/tasks/${high.id}/approve`, {
    data: {
      rationale: "Reviewed JWT/signing-key threat model; controls acknowledged before build.",
      selectedMitigations: [mitigation],
    },
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(approve.status()).toBe(200);
  const approved = (await approve.json()) as {
    ok: boolean;
    entry: { entryHash: string };
    chain: { verified: boolean };
  };
  expect(approved.ok).toBe(true);
  expect(approved.entry.entryHash).toMatch(/^[a-f0-9]{64}$/);
  expect(approved.chain.verified).toBe(true);

  // 5) Audit chain verified via the real audit route
  const auditRes = await request.get(`/api/projects/${analyzed.projectId}/audit`, {
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(auditRes.status()).toBe(200);
  const audit = (await auditRes.json()) as {
    chain: { verified: boolean; headHash: string | null };
    entries: unknown[];
  };
  expect(audit.chain.verified).toBe(true);
  expect(audit.chain.headHash).toBe(approved.entry.entryHash);
  expect(audit.entries.length).toBeGreaterThanOrEqual(1);

  // 6) Handoff for the approved HIGH task: released with audit provenance
  const handoffRes = await request.get(`/api/tasks/${high.id}/handoff`, { headers: clientIp() });
  expect(handoffRes.status()).toBe(200);
  const handoff = (await handoffRes.json()) as { prompt: string; tier: string; ready: boolean };
  expect(handoff.ready).toBe(true);
  expect(handoff.tier).toBe("HIGH");
  expect(handoff.prompt).toContain(approved.entry.entryHash);
  expect(handoff.prompt).toContain("Paste this prompt into your coding agent");

  // 7) Removed surfaces stay removed: execute + VCS routes are gone (404)
  const execGone = await request.post(`/api/tasks/${high.id}/execute`, {
    data: { projectId: analyzed.projectId },
    headers: clientIp(),
  });
  expect(execGone.status()).toBe(404);
  const vcsGone = await request.get("/api/vcs/status", { headers: clientIp() });
  expect(vcsGone.status()).toBe(404);
});

test("SSE analyze streams stage/result/done events", async ({ request }) => {
  const res = await request.post("/api/projects/analyze/stream", {
    data: { prompt: PROMPT, projectId: projectIdFor("api-sse") },
    headers: { ...clientIp(), accept: "text/event-stream" },
  });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/event-stream");
  const body = await res.text();
  expect(body).toContain("event: stage");
  expect(body).toContain("event: result");
  expect(body).toContain("event: done");
});

test("GET /api/health reports degraded-on-fallback without secrets", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as {
    status: string;
    checks: { persistence: { mode: string }; ai: { configured: boolean; mockEnabled: boolean } };
  };
  // Test server uses the in-memory ledger fallback by design.
  expect(body.status).toBe("degraded");
  expect(body.checks.persistence.mode).toBe("local-memory");
  // No real key in the E2E environment; the test-only mock gate is on.
  expect(body.checks.ai.configured).toBe(false);
  expect(body.checks.ai.mockEnabled).toBe(true);
});
