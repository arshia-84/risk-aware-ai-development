import type { NextConfig } from "next";

// Security headers (Phase 5 hardening).
//
// CSP notes:
//   * `script-src 'unsafe-inline' 'unsafe-eval'` is required by Next.js
//     inline bootstrap scripts and by Monaco's worker bootstrap;
//   * Monaco (`@monaco-editor/react`) loads its editor bundle + workers
//     from cdn.jsdelivr.net by default, hence that host in script/connect/
//     worker sources. If Monaco cannot load, the UI falls back to a local
//     read-only viewer (see src/components/editor/CodeDiff.tsx) — the CSP
//     deliberately does not open `https:` wholesale.
//   * `frame-ancestors 'none'` + `X-Frame-Options: DENY` prevent clickjacking.
// Tighten further (nonces) only with a custom server/proxy in front; do not
// remove `object-src 'none'` / `base-uri 'self'`.
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: https://cdn.jsdelivr.net",
  "worker-src 'self' blob: https://cdn.jsdelivr.net",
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
  // bundled. Required from Phase 3 on: the approval routes import the BullMQ
  // queue (best-effort enqueue) and Prisma, and bullmq ships optional
  // `@valkey/valkey-glide` imports that webpack tries to resolve.
  serverExternalPackages: [
    "bullmq",
    "ioredis",
    "@prisma/client",
    "web-tree-sitter",
    "tree-sitter-typescript",
  ],
  // Phase 5: the Tree-sitter WASM grammars are loaded from disk at runtime
  // (lib/sandbox/staticCheck.ts) and are not import-traced, so include them
  // explicitly in the standalone bundle. Without this the Docker/serverless
  // runtime reports Tree-sitter ERROR instead of running offline checks.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/tree-sitter-typescript/*.wasm",
      "./node_modules/web-tree-sitter/*.wasm",
    ],
  },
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
