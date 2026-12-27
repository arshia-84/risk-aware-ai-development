// Phase 5 E2E (API project): negative paths over real HTTP.
// Covers the required RBAC / gate / validation cases plus the Phase 5
// hardening surface (401 anonymous, 404 unknown task, 400 invalid input,
// 429 rate limited) against the production server from playwright.config.ts.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { authHeaders, developerCookie, SEEDED_ACCOUNTS, signInCookie } from "./session";

const PROMPT =
  "Build a SaaS workspace app with JWT authentication, Stripe billing webhooks, and a public /health status endpoint.";

// Phase 6: identity comes from a real session cookie (no x-actor-* headers).
// Filled in by beforeAll below from the seeded accounts.
let REVIEWER: Record<string, string> = {};
let DEVELOPER: Record<string, string> = {};

test.beforeAll(async () => {
  REVIEWER = authHeaders(await signInCookie(SEEDED_ACCOUNTS.reviewer.email, SEEDED_ACCOUNTS.reviewer.password));
  DEVELOPER = authHeaders(await developerCookie());
});

let ipCounter = 100;
function clientIp(): Record<string, string> {
  ipCounter += 1;
  return { "x-forwarded-for": `198.51.100.${ipCounter}` };
}

// Phase P1: project ids are unique per run so a re-run cannot hit 409 ALREADY_ANALYZED.
const RUN_ID = Date.now().toString(36);
function projectIdFor(label: string): string {
  return `e2e-neg-${label}-${RUN_ID}`;
}

async function analyzeHigh(request: APIRequestContext, projectId: string) {
  const res = await request.post("/api/projects/analyze", {
    data: { prompt: PROMPT, projectId },
    headers: clientIp(),
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as {
    projectId: string;
    components: Array<{ id: string; riskLevel: string; recommendedMitigations?: string[] }>;
  };
  const high = body.components.find((c) => c.riskLevel === "HIGH")!;
  return { projectId: body.projectId, high };
}

test("developer role cannot approve a HIGH task (403 FORBIDDEN)", async ({ request }) => {
  const { high } = await analyzeHigh(request, projectIdFor("dev"));
  const res = await request.post(`/api/tasks/${high.id}/approve`, {
    data: {
      rationale: "Developer attempting self-approval of a HIGH-risk task.",
      selectedMitigations: [high.recommendedMitigations![0]],
    },
    headers: { ...DEVELOPER, ...clientIp() },
  });
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { code: string }).code).toBe("FORBIDDEN");
});

test("HIGH handoff before approval returns 409 APPROVAL_REQUIRED", async ({ request }) => {
  const { high } = await analyzeHigh(request, projectIdFor("gate"));
  const res = await request.get(`/api/tasks/${high.id}/handoff`, { headers: clientIp() });
  expect(res.status()).toBe(409);
  const body = (await res.json()) as { code: string; tier: string; ready: boolean };
  expect(body.code).toBe("APPROVAL_REQUIRED");
  expect(body.tier).toBe("HIGH");
  expect(body.ready).toBe(false);
});

test("approve without any mitigation returns 400 MITIGATION_REQUIRED", async ({ request }) => {
  const { high } = await analyzeHigh(request, projectIdFor("mitigation"));
  const res = await request.post(`/api/tasks/${high.id}/approve`, {
    data: { rationale: "Looks fine, shipping it without controls.", selectedMitigations: [] },
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(res.status()).toBe(400);
  expect(((await res.json()) as { code: string }).code).toBe("MITIGATION_REQUIRED");
});

test("anonymous approve returns 401; unknown task returns 404", async ({ request }) => {
  const { high } = await analyzeHigh(request, projectIdFor("anon"));
  const anon = await request.post(`/api/tasks/${high.id}/approve`, {
    data: {
      rationale: "No identity headers at all on this approval attempt.",
      selectedMitigations: [high.recommendedMitigations![0]],
    },
    headers: clientIp(),
  });
  expect(anon.status()).toBe(401);

  const missing = await request.post("/api/tasks/no-such-task-e2e/approve", {
    data: {
      rationale: "Approving a task that does not exist in any registry.",
      selectedMitigations: ["Verify raw-body webhook HMAC signatures"],
    },
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(missing.status()).toBe(404);
  expect(((await missing.json()) as { code: string }).code).toBe("TASK_NOT_FOUND");
});

test("invalid inputs return 400 (short prompt, bad approve body)", async ({ request }) => {
  const short = await request.post("/api/projects/analyze", {
    data: { prompt: "hi" },
    headers: clientIp(),
  });
  expect(short.status()).toBe(400);

  const badApprove = await request.post("/api/tasks/some-task/approve", {
    data: { rationale: 42, selectedMitigations: "nope" },
    headers: { ...REVIEWER, ...clientIp() },
  });
  expect(badApprove.status()).toBe(400);
  const body = (await badApprove.json()) as { error: string; issues: string[] };
  expect(body.error).toBe("Invalid request");
  expect(body.issues.length).toBeGreaterThanOrEqual(2);
});

test("analyze is rate limited per client IP (429 RATE_LIMITED)", async ({ request }) => {
  const headers = { "x-forwarded-for": "192.0.2.250" };
  let seen429 = false;
  // Default analyze limit is 30/min for this bucket; loop with headroom.
  for (let i = 0; i < 40 && !seen429; i++) {
    const res = await request.post("/api/projects/analyze", {
      // Phase P1: one analysis per project, so each attempt targets a new id
      // (a repeat would legitimately answer 409 ALREADY_ANALYZED).
      data: { prompt: PROMPT, projectId: projectIdFor(`ratelimit-${i}`) },
      headers,
    });
    if (res.status() === 429) {
      seen429 = true;
      const body = (await res.json()) as { code: string; retryAfterSeconds: number };
      expect(body.code).toBe("RATE_LIMITED");
      expect(body.retryAfterSeconds).toBeGreaterThan(0);
      expect(res.headers()["retry-after"]).toBeTruthy();
    } else {
      expect(res.status()).toBe(200);
    }
  }
  expect(seen429).toBe(true);
});
