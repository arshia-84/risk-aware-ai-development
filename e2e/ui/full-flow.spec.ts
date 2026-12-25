// Phase 5 E2E (UI project): the full 5-step flow through the real browser UI
// against the production server from playwright.config.ts.
//
//   analyze (SSE) -> risk tiers shown -> HIGH approval drawer ->
//   acknowledge mitigation + rationale -> approve -> chain-verified badge ->
//   execute -> Monaco/fallback diff viewer -> graceful GITHUB_TOKEN notice
//
// Browser download required: `npx playwright install chromium` (network to
// the Playwright CDN). Where that download is unavailable, run the `api`
// project instead — it asserts the identical server-side flow. The in-process
// Vitest suite (tests/e2e/fullFlow.test.ts) covers the same steps without a
// browser. Selectors mirror the jsdom component tests (same accessible
// names/testids), so they are validated in CI even when a local sandbox
// cannot launch a browser.
import { expect, test, type Page } from "@playwright/test";
import { createDeveloperAccount, SEEDED_ACCOUNTS } from "../api/session";

// Phase 6: the workspace requires a session. The UI tests sign in through the
// /login form (real credentials, real cookie) before opening the workspace.
async function signInThroughForm(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await expect(page.getByLabel("Project requirements prompt")).toBeVisible({ timeout: 30_000 });
}

const PROMPT =
  "Build a SaaS workspace app with JWT authentication, Stripe billing webhooks, a public /health status endpoint, and user profile CRUD pages.";

async function analyzePrompt(page: Page) {
  await page.goto("/");
  await page.getByLabel("Project requirements prompt").fill(PROMPT);
  await page.getByRole("button", { name: /Analyze Project/i }).click();
  // Risk tier badges from the real analysis appear on the component cards.
  await expect(page.getByText("HIGH RISK").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("LOW RISK").first()).toBeVisible();
}

async function openHighGate(page: Page) {
  // Select the HIGH-risk component card, then open its Human Approval Drawer.
  await page
    .getByRole("button")
    .filter({ hasText: "HIGH RISK" })
    .first()
    .click();
  await page.getByRole("button", { name: /Open Human Approval Drawer/i }).click();
  await expect(page.getByTestId("approval-drawer")).toBeVisible();
}

test("full UI flow: analyze -> HIGH gate -> approve with mitigation -> execute -> VCS notice", async ({ page }) => {
  await signInThroughForm(page, SEEDED_ACCOUNTS.reviewer.email, SEEDED_ACCOUNTS.reviewer.password);
  await analyzePrompt(page);
  await openHighGate(page);

  const drawer = page.getByTestId("approval-drawer");
  // The acting identity is the signed-in session (security_reviewer); no selector.
  await expect(drawer.getByTestId("drawer-identity")).toContainText(/security_reviewer/);
  await drawer.getByRole("checkbox").first().check();
  await drawer
    .getByLabel(/Reviewer Rationale/i)
    .fill("Reviewed the threat summary and blast radius; controls acknowledged before build.");

  await drawer.getByRole("button", { name: /Approve & Unlock/i }).click();

  // Live SHA-256 chain status flips to verified inside the drawer.
  await expect(drawer.getByTestId("drawer-success-banner")).toBeVisible({ timeout: 30_000 });
  await expect(drawer.getByTestId("audit-chain-badge")).toContainText(/Chain Verified/i);
  await page.getByRole("button", { name: /Close approval drawer/i }).click();
  await expect(page.getByTestId("approval-drawer")).toBeHidden();

  // The approved HIGH task can now execute; the diff viewer renders
  // (Monaco when its CDN is reachable, the built-in fallback otherwise).
  await page.getByRole("button", { name: /Generate Code & Run Checks/i }).click();
  await expect(page.getByTestId("code-diff-viewer")).toBeVisible({ timeout: 60_000 });

  // VCS step surfaces the explicit missing-token notice, never a silent fail.
  await page.getByRole("button", { name: /Request GitHub PR/i }).click();
  await expect(page.getByTestId("github-notice")).toContainText(/GITHUB_TOKEN/i, { timeout: 30_000 });
});

test("UI negative path: a developer session sees an insufficient-role message, not a raw 403", async ({ page }) => {
  // Real signup through the API, then sign in through the form as that developer.
  const developer = await createDeveloperAccount();
  await signInThroughForm(page, developer.email, developer.password);
  await expect(page.getByTestId("account-identity")).toContainText(developer.email);

  await analyzePrompt(page);
  await openHighGate(page);

  const drawer = page.getByTestId("approval-drawer");
  await drawer.getByRole("checkbox").first().check();
  await drawer
    .getByLabel(/Reviewer Rationale/i)
    .fill("Developer attempting self-approval of a HIGH-risk component.");

  await drawer.getByRole("button", { name: /Approve & Unlock/i }).click();
  await expect(drawer.getByTestId("drawer-error-alert")).toBeVisible({ timeout: 30_000 });
  await expect(drawer.getByTestId("drawer-error-alert")).toContainText(/Insufficient role/i);
  await expect(drawer.getByTestId("drawer-error-alert")).not.toContainText(/HTTP 403/);
});
