import { describe, expect, it } from "vitest";
import { getAppUrl, getPinnedAppUrl } from "@lib/config/appUrl";
import { resolveTrustHost } from "@lib/auth/config";

describe("getAppUrl — single source of truth for the public origin", () => {
  it("prefers NEXT_PUBLIC_APP_URL over NEXTAUTH_URL", () => {
    expect(
      getAppUrl({ NEXT_PUBLIC_APP_URL: "https://app.example.com", NEXTAUTH_URL: "http://localhost:3000" }),
    ).toBe("https://app.example.com");
  });

  it("falls back to NEXTAUTH_URL, then AUTH_URL, then localhost", () => {
    expect(getAppUrl({ NEXTAUTH_URL: "https://auth.example.com" })).toBe("https://auth.example.com");
    expect(getAppUrl({ AUTH_URL: "https://a.example.com" })).toBe("https://a.example.com");
    expect(getAppUrl({})).toBe("http://localhost:3000");
  });

  it("strips trailing slashes and ignores blank values", () => {
    expect(getAppUrl({ NEXT_PUBLIC_APP_URL: "https://app.example.com/" })).toBe("https://app.example.com");
    expect(getAppUrl({ NEXT_PUBLIC_APP_URL: "  ", NEXTAUTH_URL: "https://auth.example.com///" })).toBe(
      "https://auth.example.com",
    );
  });

  it("getPinnedAppUrl returns null when nothing is pinned (middleware request-origin fallback)", () => {
    expect(getPinnedAppUrl({})).toBeNull();
    expect(getPinnedAppUrl({ NEXT_PUBLIC_APP_URL: "https://app.example.com" })).toBe("https://app.example.com");
  });
});

describe("resolveTrustHost — pinned domain trusts the configured host", () => {
  it("trusts the host when NEXT_PUBLIC_APP_URL is set (production)", () => {
    expect(resolveTrustHost({ NEXT_PUBLIC_APP_URL: "https://app.example.com", NODE_ENV: "production" })).toBe(true);
  });

  it("trusts the host when NEXTAUTH_URL is set (production)", () => {
    expect(resolveTrustHost({ NEXTAUTH_URL: "https://app.example.com", NODE_ENV: "production" })).toBe(true);
  });

  it("trusts the host in production even without a pinned origin (Cloudflare proxy; avoids UntrustedHost 500s)", () => {
    expect(resolveTrustHost({ NODE_ENV: "production" })).toBe(true);
    expect(resolveTrustHost({ NODE_ENV: "production", AUTH_TRUST_HOST: "true" })).toBe(true);
  });
});
