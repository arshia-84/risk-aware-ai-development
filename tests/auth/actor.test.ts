import { describe, expect, it } from "vitest";
import { ACTOR_HEADERS, isDevImpersonationEnabled, resolveActor, type SessionReader } from "@lib/auth/actor";
import type { SessionActor } from "@lib/auth/session";

const SESSION_ADMIN: SessionActor = { id: "user_admin", email: "admin@example.com", name: "Admin", role: "admin" };
const noSession: SessionReader = async () => null;
const withSession =
  (session: SessionActor): SessionReader =>
  async () =>
    session;

/** Test env literals: NODE_ENV is widened by the cast so any value can be exercised. */
const e = (vars: Record<string, string | undefined>): NodeJS.ProcessEnv => vars as NodeJS.ProcessEnv;

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/tasks/x/approve", { method: "POST", headers });
}

const FORGED = {
  [ACTOR_HEADERS.email]: "admin@example.com",
  [ACTOR_HEADERS.role]: "admin",
};

describe("session-based actor resolution (Phase 6)", () => {
  it("resolves the actor from a valid session, ignoring any headers", async () => {
    const resolution = await resolveActor(request({ [ACTOR_HEADERS.role]: "developer" }), e({ NODE_ENV: "production", NEXTAUTH_SECRET: "s" }), withSession(SESSION_ADMIN));
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.actor).toEqual({
      id: "user_admin",
      email: "admin@example.com",
      name: "Admin",
      role: "admin",
      source: "session",
    });
  });

  it("returns 401 UNAUTHENTICATED without a session in production, even with forged headers", async () => {
    const resolution = await resolveActor(request(FORGED), e({ NODE_ENV: "production", NEXTAUTH_SECRET: "s" }), noSession);
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(401);
    expect(resolution.code).toBe("UNAUTHENTICATED");
  });

  it("fails closed with 501 in production when no auth secret is configured", async () => {
    const resolution = await resolveActor(request(), e({ NODE_ENV: "production" }), withSession(SESSION_ADMIN));
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(501);
    expect(resolution.code).toBe("AUTH_NOT_CONFIGURED");
  });

  it("returns 401 UNAUTHENTICATED with no session and no headers outside production", async () => {
    const resolution = await resolveActor(request(), e({ NODE_ENV: "test" }), noSession);
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(401);
    expect(resolution.code).toBe("UNAUTHENTICATED");
  });

  it("treats a read failure as no session (fail closed)", async () => {
    const resolution = await resolveActor(request(), e({ NODE_ENV: "test" }), async () => {
      throw new Error("cookie store unavailable");
    });
    expect(resolution.ok).toBe(false);
  });
});

describe("dev impersonation fallback (local development only)", () => {
  const DEV = e({ NODE_ENV: "development", ALLOW_DEV_IMPERSONATION: "true" });

  it("is off by default", () => {
    expect(isDevImpersonationEnabled(e({ NODE_ENV: "development" }))).toBe(false);
    expect(isDevImpersonationEnabled(e({ NODE_ENV: "test" }))).toBe(false);
  });

  it("is never enabled in production, even with the flag set", () => {
    expect(isDevImpersonationEnabled(e({ NODE_ENV: "production", ALLOW_DEV_IMPERSONATION: "true" }))).toBe(false);
  });

  it("is ignored unless the flag is exactly 'true'", () => {
    expect(isDevImpersonationEnabled(e({ NODE_ENV: "development", ALLOW_DEV_IMPERSONATION: "1" }))).toBe(false);
    expect(isDevImpersonationEnabled(e({ NODE_ENV: "development", ALLOW_DEV_IMPERSONATION: " TRUE " }))).toBe(true);
  });

  it("does not read headers when the flag is off", async () => {
    const resolution = await resolveActor(request(FORGED), e({ NODE_ENV: "development" }), noSession);
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.code).toBe("UNAUTHENTICATED");
  });

  it("resolves the claimed identity when the flag is on, tagged as dev-impersonation", async () => {
    const resolution = await resolveActor(
      request({ [ACTOR_HEADERS.email]: "Reviewer@Example.com", [ACTOR_HEADERS.role]: "SECURITY_REVIEWER", [ACTOR_HEADERS.name]: "Ada" }),
      DEV,
      noSession,
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.actor.email).toBe("reviewer@example.com");
    expect(resolution.actor.role).toBe("security_reviewer");
    expect(resolution.actor.name).toBe("Ada");
    expect(resolution.actor.source).toBe("dev-impersonation");
    expect(resolution.actor.id).toMatch(/^actor_[0-9a-f]{24}$/);
  });

  it("still prefers a real session over impersonation headers", async () => {
    const resolution = await resolveActor(request(FORGED), DEV, withSession({ ...SESSION_ADMIN, role: "security_reviewer", email: "reviewer@example.com" }));
    expect(resolution.ok && resolution.actor.source).toBe("session");
  });

  it("rejects an unknown role and a malformed email in dev mode", async () => {
    const badRole = await resolveActor(request({ [ACTOR_HEADERS.email]: "a@example.com", [ACTOR_HEADERS.role]: "root" }), DEV, noSession);
    expect(badRole.ok).toBe(false);
    if (!badRole.ok) expect(badRole.code).toBe("UNKNOWN_ROLE");

    const badEmail = await resolveActor(request({ [ACTOR_HEADERS.email]: "nope", [ACTOR_HEADERS.role]: "admin" }), DEV, noSession);
    expect(badEmail.ok).toBe(false);
    if (!badEmail.ok) expect(badEmail.code).toBe("INVALID_ACTOR");
  });
});
