// Phase 6 E2E helper: real Auth.js credentials sign-in against the running
// server, returning the Cookie header a browser would send. Requires the seeded
// accounts (`npm run db:seed`, see PHASE_6_NOTES.md). The seed passwords come
// from SEED_ADMIN_PASSWORD / SEED_REVIEWER_PASSWORD when set, otherwise the
// documented DEV-ONLY defaults.
import { request as playwrightRequest } from "@playwright/test";

export const E2E_BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";

export const SEEDED_ACCOUNTS = {
  reviewer: {
    email: "reviewer@example.com",
    password: process.env.SEED_REVIEWER_PASSWORD ?? "Reviewer-dev-2026!",
  },
  admin: {
    email: "admin@example.com",
    password: process.env.SEED_ADMIN_PASSWORD ?? "Admin-dev-2026!",
  },
} as const;

function cookiePairs(setCookies: string[]): string[] {
  return setCookies.map((value) => value.split(";")[0]).filter((pair) => pair.includes("="));
}

/** Signs in with the credentials provider and returns `{ cookie }` for later requests. */
export async function signInCookie(email: string, password: string): Promise<string> {
  const context = await playwrightRequest.newContext({ baseURL: E2E_BASE_URL });
  try {
    const csrfResponse = await context.get("/api/auth/csrf");
    if (!csrfResponse.ok()) throw new Error(`csrf fetch failed: ${csrfResponse.status()}`);
    const { csrfToken } = (await csrfResponse.json()) as { csrfToken: string };
    const csrfCookies = cookiePairs(
      csrfResponse.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value),
    );

    const signIn = await context.post("/api/auth/callback/credentials", {
      form: { csrfToken, email, password, callbackUrl: "/", json: "true" },
      headers: { cookie: csrfCookies.join("; ") },
      maxRedirects: 0,
    });
    const sessionCookies = cookiePairs(
      signIn.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value),
    ).filter((pair) => pair.includes("session-token"));
    if (sessionCookies.length === 0) {
      throw new Error(`sign-in for ${email} did not issue a session (HTTP ${signIn.status()}). Is the database seeded?`);
    }
    return [...csrfCookies, ...sessionCookies].join("; ");
  } finally {
    await context.dispose();
  }
}

let developerCounter = 0;

/**
 * Creates a fresh `developer` account through POST /api/auth/signup (the real
 * signup path, rate-limited per client IP) and returns its credentials.
 */
export async function createDeveloperAccount(): Promise<{ email: string; username: string; password: string }> {
  developerCounter += 1;
  const handle = `dev-e2e-${Date.now()}-${developerCounter}`;
  const email = `${handle}@example.com`;
  const password = "Developer-e2e-2026!";
  const context = await playwrightRequest.newContext({ baseURL: E2E_BASE_URL });
  try {
    const response = await context.post("/api/auth/signup", {
      // Phase P1: username is required and unique on every new account.
      data: { email, username: handle, password, name: "E2E Developer" },
      headers: { "x-forwarded-for": `198.51.100.${(developerCounter % 200) + 20}` },
    });
    if (response.status() !== 201) {
      throw new Error(`signup for the E2E developer failed: HTTP ${response.status()}`);
    }
  } finally {
    await context.dispose();
  }
  return { email, username: handle, password };
}

/** Signs up a fresh developer and returns the cookie for it. */
export async function developerCookie(): Promise<string> {
  const { email, password } = await createDeveloperAccount();
  return signInCookie(email, password);
}

/** Headers for an authenticated governance call (no identity headers are sent). */
export function authHeaders(cookie: string): Record<string, string> {
  return { cookie };
}
