import { describe, expect, it } from "vitest";
import { ACTOR_HEADERS, resolveActor } from "@lib/auth/actor";

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/tasks/x/approve", { method: "POST", headers });
}

describe("actor resolution", () => {
  it("resolves the claimed identity in non-production environments", () => {
    const resolution = resolveActor(
      request({
        [ACTOR_HEADERS.email]: "Reviewer@Example.com",
        [ACTOR_HEADERS.role]: "SECURITY_REVIEWER",
        [ACTOR_HEADERS.name]: "Ada Reviewer",
      }),
      { NODE_ENV: "test" },
    );

    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.actor.email).toBe("reviewer@example.com");
    expect(resolution.actor.role).toBe("security_reviewer");
    expect(resolution.actor.name).toBe("Ada Reviewer");
    expect(resolution.actor.id).toMatch(/^actor_[0-9a-f]{24}$/);
    expect(resolution.actor.source).toBe("actor-headers");
  });

  it("derives a stable id from the email and honours an explicit id", () => {
    const first = resolveActor(request({ [ACTOR_HEADERS.email]: "a@example.com", [ACTOR_HEADERS.role]: "admin" }), { NODE_ENV: "test" });
    const second = resolveActor(request({ [ACTOR_HEADERS.email]: "a@example.com", [ACTOR_HEADERS.role]: "admin" }), { NODE_ENV: "test" });
    expect(first.ok && second.ok && first.actor.id === second.actor.id).toBe(true);

    const explicit = resolveActor(
      request({ [ACTOR_HEADERS.email]: "a@example.com", [ACTOR_HEADERS.role]: "admin", [ACTOR_HEADERS.id]: "user-123" }),
      { NODE_ENV: "test" },
    );
    expect(explicit.ok && explicit.actor.id).toBe("user-123");
  });

  it("returns 401 when no identity is supplied", () => {
    const resolution = resolveActor(request(), { NODE_ENV: "test" });
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(401);
    expect(resolution.code).toBe("MISSING_ACTOR");
  });

  it("returns 401 for a malformed email", () => {
    const resolution = resolveActor(request({ [ACTOR_HEADERS.email]: "not-an-email", [ACTOR_HEADERS.role]: "admin" }), {
      NODE_ENV: "test",
    });
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.code).toBe("INVALID_ACTOR");
  });

  it("returns 401 for an unknown role instead of defaulting", () => {
    const resolution = resolveActor(request({ [ACTOR_HEADERS.email]: "a@example.com", [ACTOR_HEADERS.role]: "root" }), {
      NODE_ENV: "test",
    });
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.code).toBe("UNKNOWN_ROLE");
  });

  it("fails closed in production unless header auth is explicitly enabled", () => {
    const headers = { [ACTOR_HEADERS.email]: "reviewer@example.com", [ACTOR_HEADERS.role]: "security_reviewer" };

    const blocked = resolveActor(request(headers), { NODE_ENV: "production" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.status).toBe(501);
      expect(blocked.code).toBe("AUTH_NOT_CONFIGURED");
    }

    const optIn = resolveActor(request(headers), { NODE_ENV: "production", GOVERNANCE_TRUST_ACTOR_HEADERS: "true" });
    expect(optIn.ok).toBe(true);
  });
});
