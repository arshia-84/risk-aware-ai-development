// Playwright E2E configuration (Phase 5).
//
// Two projects:
//   * `api` — HTTP-level tests against the real Next.js server using
//     Playwright's request context. No browser binary is needed, so this
//     project runs anywhere Node runs (see README "Running E2E tests").
//   * `ui`  — full browser flow through the demo workspace. Requires a
//     browser download (`npx playwright install chromium`), which needs
//     network access to the Playwright CDN; in restricted sandboxes that
//     download is blocked and the identical flow is covered by the `api`
//     project plus `tests/e2e/fullFlow.test.ts` (in-process route handlers).
//
// The web server runs `next dev` with NODE_ENV=test + ALLOW_MOCK_AI=true so
// the deterministic test-only mock LLM is active (finalization requires a
// real AI key in production; the mock gate is honoured only under
// NODE_ENV=test, which a production `next start` can never satisfy).
// Environment: in-memory audit ledger, no provider credentials.
// Phase 6: identity is a real Auth.js session (no header shim). The API and UI
// specs sign in with the seeded accounts, so the database must be migrated and
// seeded first (see PHASE_6_NOTES.md). Rate limiting trusts `x-forwarded-for`
// here so each test can use its own client-IP bucket; that flag is test-server-only.
import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: {
    // Dev server in test mode (see header comment): NODE_ENV=test unlocks
    // the test-only mock AI; routes compile on first hit, hence the timeout.
    command: `npx next dev -p ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: {
      PORT: String(PORT),
      NODE_ENV: "test",
      ALLOW_MOCK_AI: "true",
      GOVERNANCE_AUDIT_STORE: "memory",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://raad:raad@localhost:5432/raad?schema=public",
      NEXTAUTH_URL: baseURL,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET ?? "e2e-only-secret-not-for-production-0123456789",
      OPENAI_API_KEY: "",
      RATE_LIMIT_STORE: "memory",
      RATE_LIMIT_TRUST_PROXY_HEADERS: "true",
    },
  },
  projects: [
    {
      name: "api",
      testDir: "./e2e/api",
    },
    {
      name: "ui",
      testDir: "./e2e/ui",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
