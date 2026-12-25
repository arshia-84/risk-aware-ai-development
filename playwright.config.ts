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
// The web server is a production build (`next build && next start`) with a
// deterministic, credential-free environment: in-memory audit ledger,
// offline sandbox, no OpenAI/GitHub credentials, queue side effects off.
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
    // Production standalone bundle — the same layout the Dockerfile ships
    // (static assets copied next to the traced server files).
    command: `npm run build && cp -R .next/static .next/standalone/.next/static && node .next/standalone/server.js`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: {
      PORT: String(PORT),
      NODE_ENV: "production",
      GOVERNANCE_AUDIT_STORE: "memory",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://raad:raad@localhost:5432/raad?schema=public",
      NEXTAUTH_URL: baseURL,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET ?? "e2e-only-secret-not-for-production-0123456789",
      GOVERNANCE_ENQUEUE: "false",
      SANDBOX_MODE: "offline",
      SEMGREP_ENABLED: "false",
      OPENAI_API_KEY: "",
      GITHUB_TOKEN: "",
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
