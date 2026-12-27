// Route protection (Phase 6). Next.js middleware runs on the Edge runtime
// (OpenNext bundles it separately from the Node-runtime routes), so it uses
// the edge-safe config only (no Prisma/bcrypt).
//
// Protected: / (redirects to /dashboard), /dashboard and /dashboard/*, /demo and /demo/* (legacy redirect).
// An unauthenticated request is redirected to /login?callbackUrl=<original path>.
// The redirect is built here, not by Auth.js, so it uses the pinned public origin
// (lib/config/appUrl `getAppUrl()` — NEXT_PUBLIC_APP_URL/NEXTAUTH_URL) instead of
// the internal host the server sees behind a proxy. With nothing pinned it falls
// back to the request origin (local development behind arbitrary ports).
// The matcher below must stay in sync with PROTECTED_PATHS in lib/auth/config.ts.

import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig, isAuthorizedRequest } from "@lib/auth/config";
import { getPinnedAppUrl } from "@lib/config/appUrl";

const { auth } = NextAuth(authConfig);

function publicOrigin(requestOrigin: string): string {
  const pinned = getPinnedAppUrl();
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
