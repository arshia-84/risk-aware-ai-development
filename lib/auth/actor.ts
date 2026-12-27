// Actor resolution for governance endpoints (Phase 6).
//
// Identity comes from the Auth.js session cookie (`readSessionActor`). The
// resolver order is:
//
//   1. a valid session           → actor.source = "session"          (all environments)
//   2. no session, dev flag on   → actor.source = "dev-impersonation" (NOT production)
//   3. anything else             → 401 UNAUTHENTICATED
//
// Dev impersonation (x-actor-email / x-actor-role headers) is a LOCAL-DEVELOPMENT
// ONLY fallback. It is honoured only when BOTH `NODE_ENV !== "production"` and
// `ALLOW_DEV_IMPERSONATION=true` are set (default: off). A header-supplied role is a
// claim, not a credential: it is never consulted in production, and it is ignored
// whenever a real session exists. The role is re-checked against PostgreSQL by the
// governance task repository when a database is reachable.
//
// Production without NEXTAUTH_SECRET/AUTH_SECRET fails closed with 501
// AUTH_NOT_CONFIGURED: sessions cannot be verified, so no request is trusted.

import { sha256Hex } from "../crypto/sha256";
import { normalizeRole, ROLES, type Role } from "./rbac";
import { readSessionActor, type SessionActor } from "./session";

/** Dev-impersonation headers (honoured only when `isDevImpersonationEnabled`). */
export const ACTOR_HEADERS = {
  email: "x-actor-email",
  role: "x-actor-role",
  id: "x-actor-id",
  name: "x-actor-name",
  // Phase P2: dev-only claimed username (session actors carry the real one).
  username: "x-actor-username",
} as const;

export interface Actor {
  /** Stable identifier used for audit records (DB user id when known). */
  id: string;
  email: string;
  name?: string;
  /** Role from the session (or claimed, in dev impersonation). Re-checked when a DB is reachable. */
  role: Role;
  /** Phase P2: unique handle when known (session token / dev header); lets review requests be addressed by `@username`. */
  username?: string | null;
  source: "session" | "dev-impersonation";
}

export type ActorErrorCode =
  | "UNAUTHENTICATED"
  | "AUTH_NOT_CONFIGURED"
  | "INVALID_ACTOR"
  | "UNKNOWN_ROLE";

export type ActorResolution =
  | { ok: true; actor: Actor }
  | { ok: false; status: 401 | 501; code: ActorErrorCode; message: string };

export type SessionReader = () => Promise<SessionActor | null>;

const EMAIL_PATTERN = /^[^\s@]{1,120}@[^\s@]{1,120}$/;
const ID_PATTERN = /^[A-Za-z0-9._:@-]{1,120}$/;

/** True only outside production AND with `ALLOW_DEV_IMPERSONATION=true`. */
export function isDevImpersonationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== "production" && (env.ALLOW_DEV_IMPERSONATION ?? "").trim().toLowerCase() === "true";
}

function stableActorId(email: string): string {
  return `actor_${sha256Hex(email.toLowerCase()).slice(0, 24)}`;
}

async function readSessionSafely(): Promise<SessionActor | null> {
  try {
    return await readSessionActor();
  } catch {
    // e.g. called outside a request scope, or the session cookie is unreadable.
    return null;
  }
}

/**
 * Resolves the acting user for a governance request.
 * Never throws: callers map `status` + `code` onto the HTTP response.
 */
export async function resolveActor(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  readSession: SessionReader = readSessionSafely,
): Promise<ActorResolution> {
  if (env.NODE_ENV === "production" && !(env.NEXTAUTH_SECRET || env.AUTH_SECRET)) {
    return {
      ok: false,
      status: 501,
      code: "AUTH_NOT_CONFIGURED",
      message: "Authentication is not configured (NEXTAUTH_SECRET is missing). Governance endpoints fail closed.",
    };
  }

  let session: SessionActor | null = null;
  try {
    session = await readSession();
  } catch {
    // Unreadable session = no session (fail closed).
    session = null;
  }
  if (session) {
    return {
      ok: true,
      actor: {
        id: session.id,
        email: session.email,
        ...(session.name ? { name: session.name } : {}),
        ...(session.username ? { username: session.username } : {}),
        role: session.role,
        source: "session",
      },
    };
  }

  if (!isDevImpersonationEnabled(env)) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Sign in is required to use this endpoint.",
    };
  }

  return resolveDevImpersonation(request);
}

/**
 * LOCAL-DEVELOPMENT ONLY. Reads `x-actor-*` headers as a claimed identity.
 * Only reachable through `resolveActor` when `isDevImpersonationEnabled` is true.
 */
function resolveDevImpersonation(request: Request): ActorResolution {
  const headers = request.headers;
  const email = (headers.get(ACTOR_HEADERS.email) ?? "").trim().toLowerCase();
  const rawRole = headers.get(ACTOR_HEADERS.role);
  const rawId = (headers.get(ACTOR_HEADERS.id) ?? "").trim();
  const rawName = (headers.get(ACTOR_HEADERS.name) ?? "").trim();

  if (!email && !rawRole) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Sign in is required to use this endpoint.",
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
  // Phase P2 (dev impersonation only): an optional claimed username, normalized
  // like signup handles. Ignored unless it looks like a username.
  const rawUsername = (headers.get(ACTOR_HEADERS.username) ?? "").trim().toLowerCase();
  const username = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/.test(rawUsername) ? rawUsername : undefined;

  return {
    ok: true,
    actor: {
      id: rawId && ID_PATTERN.test(rawId) ? rawId : stableActorId(email),
      email,
      ...(name ? { name } : {}),
      ...(username ? { username } : {}),
      role,
      source: "dev-impersonation",
    },
  };
}
