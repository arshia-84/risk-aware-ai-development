// Actor resolution for governance endpoints (sandbox authentication shim).
//
// PHASE 5 STATUS — real authentication is still NOT wired (known gap, see
// PHASE_5_NOTES.md "Closing the authN gap" for the exact remaining work):
// `next-auth` is installed but there is no `[...nextauth]` route and no
// session is ever read. To close the gap: (1) add the NextAuth route +
// provider (NextAuth itself, or Clerk via its SDK), (2) map the session to
// `{ email, role }` from the persisted `User.role`, (3) make this resolver
// read the server session instead of headers, and (4) delete the header
// trust path below. Until then this module resolves the acting user from
// explicit request headers so the RBAC + audit pipeline can be exercised
// end-to-end:
//
//   x-actor-email: reviewer@example.com
//   x-actor-role:  security_reviewer
//   x-actor-id:    <optional stable id>
//   x-actor-name:  <optional display name>
//
// SECURITY NOTES (documented in PHASE_3_NOTES.md):
//  - A header-provided role is a *claim*, not a credential. It is only trusted
//    in non-production environments, or when `GOVERNANCE_TRUST_ACTOR_HEADERS`
//    is explicitly "true" (local demos/tests).
//  - In production without that opt-in the resolver fails closed with 501, so a
//    deployment cannot silently ship header-based authentication.
//  - When the Prisma store is available the persisted `User.role` is
//    authoritative: a claimed role that disagrees with the database is ignored
//    (see `lib/governance/tasks.ts`).

import { createHash } from "node:crypto";
import { normalizeRole, ROLES, type Role } from "./rbac";

export const ACTOR_HEADERS = {
  email: "x-actor-email",
  role: "x-actor-role",
  id: "x-actor-id",
  name: "x-actor-name",
} as const;

export interface Actor {
  /** Stable identifier used for audit records (DB user id when known). */
  id: string;
  email: string;
  name?: string;
  /** Claimed role. Always re-checked against the authoritative role before use. */
  role: Role;
  source: "actor-headers";
}

export type ActorErrorCode =
  | "AUTH_NOT_CONFIGURED"
  | "MISSING_ACTOR"
  | "INVALID_ACTOR"
  | "UNKNOWN_ROLE";

export type ActorResolution =
  | { ok: true; actor: Actor }
  | { ok: false; status: 401 | 501; code: ActorErrorCode; message: string };

const EMAIL_PATTERN = /^[^\s@]{1,120}@[^\s@]{1,120}$/;
const ID_PATTERN = /^[A-Za-z0-9._:@-]{1,120}$/;

function stableActorId(email: string): string {
  return `actor_${createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 24)}`;
}

/**
 * Resolves the acting user for a governance request.
 * Never throws: callers map `status` + `code` onto the HTTP response.
 */
export function resolveActor(request: Request, env: NodeJS.ProcessEnv = process.env): ActorResolution {
  if (env.NODE_ENV === "production" && env.GOVERNANCE_TRUST_ACTOR_HEADERS !== "true") {
    return {
      ok: false,
      status: 501,
      code: "AUTH_NOT_CONFIGURED",
      message:
        "No authentication provider is configured. Governance endpoints fail closed in production until NextAuth sessions are wired.",
    };
  }

  const headers = request.headers;
  const email = (headers.get(ACTOR_HEADERS.email) ?? "").trim().toLowerCase();
  const rawRole = headers.get(ACTOR_HEADERS.role);
  const rawId = (headers.get(ACTOR_HEADERS.id) ?? "").trim();
  const rawName = (headers.get(ACTOR_HEADERS.name) ?? "").trim();

  if (!email && !rawRole) {
    return {
      ok: false,
      status: 401,
      code: "MISSING_ACTOR",
      message: `Caller identity is required. Send ${ACTOR_HEADERS.email} and ${ACTOR_HEADERS.role} headers.`,
    };
  }

  if (!EMAIL_PATTERN.test(email)) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_ACTOR",
      message: `${ACTOR_HEADERS.email} must be a valid email address.`,
    };
  }

  const role = normalizeRole(rawRole);
  if (!role) {
    return {
      ok: false,
      status: 401,
      code: "UNKNOWN_ROLE",
      message: `${ACTOR_HEADERS.role} must be one of: ${ROLES.join(", ")}.`,
    };
  }

  const name = rawName ? rawName.slice(0, 120) : undefined;

  return {
    ok: true,
    actor: {
      id: rawId && ID_PATTERN.test(rawId) ? rawId : stableActorId(email),
      email,
      ...(name ? { name } : {}),
      role,
      source: "actor-headers",
    },
  };
}
