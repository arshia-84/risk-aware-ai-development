import type { NextConfig } from "next";

// Security headers (Phase 5 hardening; CSP tightened in finalization after
// the Monaco editor was removed — no third-party script hosts remain).
//
// CSP notes:
//   * `script-src 'unsafe-inline'` is required by Next.js inline bootstrap
//     scripts without nonces;
//   * `frame-ancestors 'none'` + `X-Frame-Options: DENY` prevent clickjacking.
// Tighten further (nonces) only with a custom server/proxy in front; do not
// remove `object-src 'none'` / `base-uri 'self'`.
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for the Docker image (see Dockerfile).
  // Vercel ignores this setting; it does not affect `next dev`.
  output: "standalone",
  // Server-only packages are loaded with Node's resolver instead of being
  // bundled (Prisma's engine loading and ioredis work best unbundled).
  serverExternalPackages: ["ioredis", "@prisma/client"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
