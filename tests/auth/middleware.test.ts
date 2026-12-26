// Route protection (Phase 6): unauthenticated requests to protected paths are
// redirected to /login; public paths pass through.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "vitest-only-secret-not-for-production-0123456789";
  process.env.NEXTAUTH_URL = "http://localhost:3000";
});

import { middleware as authMiddleware, config } from "@/middleware";
import { isAuthorizedRequest, isProtectedPath } from "@lib/auth/config";

// The Auth.js wrapper is typed for its own request shape; the runtime accepts a NextRequest.
const middleware = authMiddleware as unknown as (request: NextRequest) => Promise<Response>;

describe("route protection", () => {
  it("redirects an unauthenticated /dashboard request to /login, preserving the target", async () => {
    const response = await middleware(new NextRequest("http://localhost:3000/dashboard"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("callbackUrl")).toBe("/dashboard");
  });

  it("protects nested dashboard routes and the demo", async () => {
    for (const path of ["/dashboard/settings", "/demo"]) {
      const response = await middleware(new NextRequest(`http://localhost:3000${path}`));
      expect(response.status, path).toBe(307);
      expect(new URL(response.headers.get("location") ?? "").pathname, path).toBe("/login");
    }
  });

  it("lets public pages through without a session", async () => {
    for (const path of ["/login", "/signup", "/api/health"]) {
      const response = await middleware(new NextRequest(`http://localhost:3000${path}`));
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("matcher covers exactly the protected routes", () => {
    expect(config.matcher).toEqual(["/", "/dashboard", "/dashboard/:path*", "/demo", "/demo/:path*"]);
  });

  it("pure decision: protected paths require a signed-in user; the match is on whole segments", () => {
    expect(isProtectedPath("/dashboard")).toBe(true);
    expect(isProtectedPath("/dashboardx")).toBe(false);
    expect(isProtectedPath("/demo/x")).toBe(true);
    expect(isAuthorizedRequest("/dashboard", false)).toBe(false);
    expect(isAuthorizedRequest("/dashboard", true)).toBe(true);
    expect(isProtectedPath("/")).toBe(true);
    expect(isProtectedPath("/anything-else")).toBe(false);
    expect(isAuthorizedRequest("/", false)).toBe(false);
    expect(isAuthorizedRequest("/", true)).toBe(true);
  });

  it("always trusts the request host (single-origin Cloudflare deployment; otherwise Auth.js 500s with UntrustedHost)", async () => {
    const { resolveTrustHost } = await import("@lib/auth/config");
    expect(resolveTrustHost({ NODE_ENV: "production", NEXTAUTH_URL: "https://risk.example.com" })).toBe(true);
    expect(resolveTrustHost({ NODE_ENV: "production", AUTH_URL: "https://risk.example.com" })).toBe(true);
    expect(resolveTrustHost({ NODE_ENV: "production", AUTH_TRUST_HOST: "true" })).toBe(true);
    expect(resolveTrustHost({ NODE_ENV: "production" })).toBe(true);
    expect(resolveTrustHost({ NODE_ENV: "development" })).toBe(true);
  });
});
