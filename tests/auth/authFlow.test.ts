// Login round trip through the real Auth.js route handlers (Credentials provider,
// JWT session cookie) against an in-memory account store.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "vitest-only-secret-not-for-production-0123456789";
  process.env.NEXTAUTH_URL = "http://localhost:3000";
});

import { GET as authGet, POST as authPost } from "@/app/api/auth/[...nextauth]/route";
import { createAccount } from "@lib/auth/accounts";
import { safeCallbackPath } from "@lib/auth/redirect";
import { createMemoryAccountRepository, setAccountRepositoryForTests } from "@lib/auth/userStore";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct-horse-battery";

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
}

function cookieValue(cookies: string[], prefix: string): string | undefined {
  return cookies.find((cookie) => cookie.startsWith(`${prefix}=`));
}

async function signIn(email: string, password: string) {
  const csrf = await authGet(new NextRequest(`${ORIGIN}/api/auth/csrf`));
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  const csrfCookies = setCookies(csrf);

  const body = new URLSearchParams({
    csrfToken,
    email,
    password,
    callbackUrl: `${ORIGIN}/dashboard`,
    json: "true",
  });
  const response = await authPost(
    new NextRequest(`${ORIGIN}/api/auth/callback/credentials`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: ORIGIN,
        cookie: csrfCookies.join("; "),
      },
      body,
    }),
  );
  return { response, cookies: [...csrfCookies, ...setCookies(response)] };
}

async function sessionFor(cookies: string[]) {
  const response = await authGet(
    new NextRequest(`${ORIGIN}/api/auth/session`, { headers: { cookie: cookies.join("; ") } }),
  );
  // Auth.js answers an anonymous /session request with `null`.
  return (await response.json()) as { user?: { id: string; email: string; role: string; passwordHash?: string } } | null;
}

beforeEach(async () => {
  await resetRateLimitsForTests();
});

describe("login returns a session (Auth.js + Credentials + JWT)", () => {
  it("issues a session cookie carrying the user id and role, and never the password hash", async () => {
    const repo = createMemoryAccountRepository();
    setAccountRepositoryForTests(repo);
    await createAccount({ email: "dev@example.com", username: "dev", password: PASSWORD, name: "Dev" }, repo);

    const { response, cookies } = await signIn("dev@example.com", PASSWORD);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
    expect(cookieValue(cookies, "authjs.session-token")).toBeDefined();

    const session = await sessionFor(cookies);
    expect(session?.user).toMatchObject({ email: "dev@example.com", role: "developer" });
    expect(session?.user?.id).toMatch(/^user_mem_/);
    expect(JSON.stringify(session)).not.toContain("passwordHash");
    setAccountRepositoryForTests(undefined);
  });

  it("carries the persisted role into the session (admin)", async () => {
    const repo = createMemoryAccountRepository();
    setAccountRepositoryForTests(repo);
    await createAccount({ email: "admin@example.com", username: "admin-flow", password: PASSWORD }, repo);
    repo.records[0].role = "admin";

    const { cookies } = await signIn("admin@example.com", PASSWORD);
    expect((await sessionFor(cookies))?.user?.role).toBe("admin");
    setAccountRepositoryForTests(undefined);
  });

  it("issues no session for a wrong password", async () => {
    const repo = createMemoryAccountRepository();
    setAccountRepositoryForTests(repo);
    await createAccount({ email: "dev@example.com", username: "dev-wrong-pass", password: PASSWORD }, repo);

    const { response, cookies } = await signIn("dev@example.com", "wrong-password-value");
    // Auth.js redirects failed credential sign-ins to the custom sign-in page with an error code.
    expect(response.headers.get("location")).toContain("/login?error=CredentialsSignin");
    expect(cookieValue(cookies, "authjs.session-token")).toBeUndefined();
    expect((await sessionFor(cookies))?.user).toBeUndefined();
    setAccountRepositoryForTests(undefined);
  });

  it("issues no session when no account database is configured", async () => {
    setAccountRepositoryForTests(null);
    const { cookies } = await signIn("dev@example.com", PASSWORD);
    expect(cookieValue(cookies, "authjs.session-token")).toBeUndefined();
    setAccountRepositoryForTests(undefined);
  });
});

describe("safeCallbackPath (open-redirect guard)", () => {
  it("keeps same-site paths and strips absolute origins", () => {
    expect(safeCallbackPath("/demo")).toBe("/demo");
    expect(safeCallbackPath("/dashboard/settings?tab=1")).toBe("/dashboard/settings?tab=1");
    expect(safeCallbackPath("http://localhost:3000/dashboard")).toBe("/dashboard");
    expect(safeCallbackPath("https://evil.example/steal")).toBe("/steal");
  });

  it("falls back to /dashboard for protocol-relative, empty, or login-loop targets", () => {
    expect(safeCallbackPath("//evil.example")).toBe("/dashboard");
    expect(safeCallbackPath("/\\evil.example")).toBe("/dashboard");
    expect(safeCallbackPath(undefined)).toBe("/dashboard");
    expect(safeCallbackPath("")).toBe("/dashboard");
    expect(safeCallbackPath("/login")).toBe("/dashboard");
    expect(safeCallbackPath(["/demo", "/x"])).toBe("/demo");
  });
});
