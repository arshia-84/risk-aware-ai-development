// Test helper (Phase 6): controls the Auth.js session that `readSessionActor`
// reports during a test. A test file must declare, at its top level:
//
//   vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));
//
// Then `signedInAs(role)` / `signedOut()` set the session for subsequent calls.
import { vi } from "vitest";
import { readSessionActor } from "@lib/auth/session";
import type { Role } from "@lib/auth/rbac";

export const SESSION_EMAILS: Record<Role, string> = {
  developer: "developer@example.com",
  security_reviewer: "reviewer@example.com",
  admin: "admin@example.com",
};

export const SESSION_USERNAMES: Record<Role, string> = {
  developer: "developer",
  security_reviewer: "reviewer",
  admin: "admin",
};

export function signedInAs(role: Role, email: string = SESSION_EMAILS[role], username: string = SESSION_USERNAMES[role]): void {
  vi.mocked(readSessionActor).mockResolvedValue({ id: `user_${role}`, email, role, username });
}

export function signedOut(): void {
  vi.mocked(readSessionActor).mockResolvedValue(null);
}

/**
 * Sets the mocked session for the request about to be built and returns the
 * (empty) header object to pass to the request. Identity is carried by the
 * session cookie in production, so no identity headers are sent.
 */
export function sessionHeaders(role: Role | null, email?: string, username?: string): Record<string, string> {
  if (role) signedInAs(role, email, username);
  else signedOut();
  return {};
}
