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
import { normalizeUsername } from "./validation";

export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

/**
 * Routes that require a signed-in session. Matched on whole path segments.
 * "/" redirects signed-in users to /dashboard (Phase P3; the demo workspace
 * was removed), so it is protected too; it matches only the exact root
 * path, never every route. "/demo" is kept protected so legacy links land
 * on the login redirect rather than revealing the route.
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
 * Host trust (Auth.js `UntrustedHost` guard). ALWAYS trusted in this deployment:
 * the app is served from a single origin behind Cloudflare's proxy, which
 * owns/rewrites the Host header. Auth.js throws `UntrustedHost` (HTTP 500 on
 * every auth route — failed logins) when the forwarded host is not trusted, which
 * is exactly the production failure this fixes. `NEXTAUTH_URL` should still be
 * pinned to the canonical origin (Auth.js builds callback/redirect URLs from it,
 * while NEXT_PUBLIC_APP_URL is what the app itself uses via `getAppUrl()`), and
 * `AUTH_TRUST_HOST=true` is documented in `.env.example` as the explicit opt-in
 * for other proxied hosts — both agree with the default below.
 */
export function resolveTrustHost(env: NodeJS.ProcessEnv = process.env): boolean {
  if (getPinnedAppUrl(env)) return true;
  if ((env.AUTH_TRUST_HOST ?? "").trim().toLowerCase() === "true") return true;
  // Single-origin Cloudflare Workers deployment behind Cloudflare's proxy: trust
  // the forwarded host rather than 500-ing every auth request (see above).
  // Local development is covered by the same rule.
  return true;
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
    jwt({ token, user, trigger, session }) {
      if (user) {
        token.uid = user.id;
        token.role = isRole(user.role) ? user.role : "developer";
        // Phase P2: carry the unique username so server code can address
        // review requests to `@username` without a database lookup.
        token.username = typeof user.username === "string" && user.username ? user.username : null;
      } else if (trigger === "update" && session && typeof session === "object") {
        // Phase P4: `useSession().update({ username })` after a rename in
        // /dashboard/settings refreshes the token so the nav and any later
        // `@username` addressing use the new handle without a hard reload.
        // Only the username is updatable here (role changes stay admin-only).
        const nextUsername = (session as { username?: unknown }).username;
        if (typeof nextUsername === "string" && nextUsername.trim()) {
          token.username = normalizeUsername(nextUsername);
        }
      }
      return token;
    },
    session({ session, token }) {
      session.user.id = typeof token.uid === "string" ? token.uid : "";
      session.user.role = isRole(token.role) ? token.role : "developer";
      session.user.username = typeof token.username === "string" && token.username ? token.username : null;
      return session;
    },
  },
} satisfies NextAuthConfig;
