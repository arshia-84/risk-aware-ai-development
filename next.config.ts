import path from "node:path";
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
  // The Cloudflare Workers deployment does NOT use this output: it runs
  // `opennextjs-cloudflare build` (@opennextjs/cloudflare, see
  // open-next.config.ts / wrangler.jsonc / DEPLOYMENT.md), which drives
  // `next build` itself and adapts the result into a Worker + static
  // assets under .open-next/. `standalone` is harmless there (the adapter
  // reads the standard build output) and Vercel ignores the setting; it
  // does not affect `next dev`.
  output: "standalone",
  // OpenNext builds the app's server bundle before adapting it to workerd.
  // In Worker builds, point the app's @prisma/client import directly at the
  // generated WASM client entry. That entry uses Prisma's client engine
  // (driver-adapter compatible) and never the default fs-backed Node loader.
  // Keep the alias scoped to Worker builds; local next build/start use Node.
  webpack(config, { isServer, nextRuntime }) {
    if (isServer && nextRuntime !== "edge" && process.env.PRISMA_WORKER_BUILD === "1") {
      config.resolve.alias["@prisma/client$"] = path.resolve(
        process.cwd(),
        "node_modules/.prisma/client/wasm.js",
      );
      config.experiments = {
        ...config.experiments,
        asyncWebAssembly: true,
      };
    }
    return config;
  },
  // ioredis is Node-only; it is loaded dynamically (lib/security/rateLimit.ts)
  // and the rate limiter falls back to in-memory counters when unavailable
  // (e.g. in the Workers runtime, where ioredis' dns/net/tls deps cannot
  // run), so it stays external. The Prisma client is deliberately NOT
  // external: with the client engine + Neon driver adapter (lib/prisma.ts)
  // it is pure JavaScript and must be bundled into the Worker — there is
  // no native engine binary to load.
  serverExternalPackages: ["ioredis"],
  // Prisma's generated package normally stays external in Next builds. Force
  // its app import through webpack so the Worker-only WASM alias above is
  // applied rather than deferring resolution to Node at runtime.
  transpilePackages: ["@prisma/client"],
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
