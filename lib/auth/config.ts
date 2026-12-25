// Edge-safe Auth.js configuration (Phase 6).
//
// This file must NOT import Prisma, bcrypt or any Node-only module: it is loaded
// by `src/middleware.ts`, which runs on the Edge runtime. The Node-only pieces
// (Credentials provider + database lookup) live in `lib/auth/nextauth.ts`.
//
// Session strategy: JWT (stateless signed cookie). Auth.js requires JWT sessions
// for the Credentials provider, and it keeps the session check cheap in middleware.
// The token carries `id` and `role` as a snapshot taken at sign-in; it expires
// after SESSION_MAX_AGE_SECONDS. Governance decisions re-read the role from
// PostgreSQL when it is reachable (`lib/governance/prismaTasks.ts`), so a role
// change takes effect immediately there.

import type { NextAuthConfig } from "next-auth";
import { getPinnedAppUrl } from "../config/appUrl";
import { ROLES, type Role } from "./rbac";

export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

/**
 * Routes that require a signed-in session. Matched on whole path segments.
 * "/" serves the risk workspace (same UI as /demo), so it is protected too;
 * it matches only the exact root path, never every route.
 */
export const PROTECTED_PATHS = ["/", "/dashboard", "/demo"] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PATHS.some((base) =>
    base === "/" ? pathname === "/" : pathname === base || pathname.startsWith(`${base}/`),
  );
}

/** Pure decision used by the `authorized` callback (and tested directly). */
export function isAuthorizedRequest(pathname: string, signedIn: boolean): boolean {
  return !isProtectedPath(pathname) || signedIn;
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/**
 * Host trust (Auth.js `UntrustedHost` guard). Trusted only when the public origin
 * is pinned (NEXTAUTH_URL / AUTH_URL), when an operator opted in explicitly with
 * AUTH_TRUST_HOST=true, or in local development. Production without a pinned
 * origin therefore rejects requests whose Host header is not the configured one.
 */
export function resolveTrustHost(env: NodeJS.ProcessEnv = process.env): boolean {
  // A pinned public origin (NEXT_PUBLIC_APP_URL / NEXTAUTH_URL / AUTH_URL via
  // lib/config/appUrl) means Auth.js may trust the configured host. Keep
  // NEXTAUTH_URL set to the same value as NEXT_PUBLIC_APP_URL in production:
  // Auth.js builds its callback/redirect URLs from NEXTAUTH_URL (AUTH_URL),
  // while NEXT_PUBLIC_APP_URL is what the app itself uses (getAppUrl()).
  if (getPinnedAppUrl(env)) return true;
  if ((env.AUTH_TRUST_HOST ?? "").trim().toLowerCase() === "true") return true;
  return env.NODE_ENV !== "production";
}

export const authConfig = {
  secret: process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET,
  trustHost: resolveTrustHost(),
  providers: [],
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
  pages: { signIn: "/login" },
  callbacks: {
    authorized({ auth, request }) {
      return isAuthorizedRequest(request.nextUrl.pathname, Boolean(auth?.user));
    },
    jwt({ token, user }) {
      if (user) {
        token.uid = user.id;
        token.role = isRole(user.role) ? user.role : "developer";
      }
      return token;
    },
    session({ session, token }) {
      session.user.id = typeof token.uid === "string" ? token.uid : "";
      session.user.role = isRole(token.role) ? token.role : "developer";
      return session;
    },
  },
} satisfies NextAuthConfig;
