// Route protection (Phase 6). Runs on the Edge runtime, so it uses the edge-safe
// config only (no Prisma/bcrypt).
//
// Protected: / (the workspace), /dashboard and /dashboard/*, /demo and /demo/*.
// An unauthenticated request is redirected to /login?callbackUrl=<original path>.
// The redirect is built here, not by Auth.js, so it uses the pinned public origin
// (NEXTAUTH_URL) instead of the internal host the server sees behind a proxy.
// The matcher below must stay in sync with PROTECTED_PATHS in lib/auth/config.ts.

import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig, isAuthorizedRequest } from "@lib/auth/config";

const { auth } = NextAuth(authConfig);

function publicOrigin(requestOrigin: string): string {
  const pinned = (process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "").trim();
  if (!pinned) return requestOrigin;
  try {
    return new URL(pinned).origin;
  } catch {
    return requestOrigin;
  }
}

export const middleware = auth((request) => {
  const { pathname, search, origin } = request.nextUrl;
  if (isAuthorizedRequest(pathname, Boolean(request.auth?.user))) {
    return NextResponse.next();
  }
  const login = new URL("/login", publicOrigin(origin));
  login.searchParams.set("callbackUrl", `${pathname}${search}`);
  return NextResponse.redirect(login);
});

export default middleware;

export const config = {
  matcher: ["/", "/dashboard", "/dashboard/:path*", "/demo", "/demo/:path*"],
};
