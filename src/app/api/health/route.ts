// GET /api/health — liveness/readiness probe (Phase 5).
//
// Always returns HTTP 200 when the process itself is serving (liveness), and
// reports per-dependency status in the body so an orchestrator/monitor can
// distinguish "process up" from "ready for production traffic":
//
//   status: "ok"        database-backed governance is live (Prisma mode)
//           "degraded"  serving requests, but on a documented fallback
//                       (local file/memory audit ledger, Redis error, …)
//
// No authentication is required and no secret values are ever included —
// only booleans/modes. Point your platform health check here; alert on
// `status: "degraded"` sustained > a few minutes, and on
// `checks.redis: "error"`. See DEPLOYMENT.md (Monitoring).

import { NextResponse } from "next/server";
import { getAiStatus } from "@lib/ai/provider";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { getRateLimitConfig, loadRedisConstructor } from "@lib/security/rateLimit";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

export const dynamic = "force-dynamic";

type RedisHealth = "ok" | "error" | "not_configured";

// Module-load timestamp backing `uptimeSeconds` below. `process.uptime()`
// throws in the Edge runtime ("A Node.js API is used (process.uptime) which
// is not supported in the Edge Runtime"), so uptime is derived from
// `Date.now()` instead — available in every runtime this route runs on.
const MODULE_LOADED_AT_MS = Date.now();

interface PingClient {
  on(event: string, listener: () => void): unknown;
  connect(): Promise<unknown>;
  ping(): Promise<unknown>;
  quit(): Promise<unknown>;
  disconnect(): void;
}

async function pingRedis(redisUrl: string): Promise<RedisHealth> {
  let client: PingClient | null = null;
  try {
    // Loaded via `loadRedisConstructor` (runtime-variable specifier) so the
    // Cloudflare/Next-on-Pages Edge build never tries to resolve ioredis and
    // its Node core deps (`dns`/`net`/`tls`), which are unavailable there.
    // On Edge the import rejects and this check reports `redis: "error"`
    // (the documented fallback); on Node/Docker it is a normal dynamic import.
    const Redis = await loadRedisConstructor();
    client = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      connectTimeout: 400,
      commandTimeout: 400,
    }) as unknown as PingClient;
    client.on("error", () => undefined);
    const work = (async () => {
      await client!.connect();
      return client!.ping();
    })();
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("redis ping timed out")), 600),
    );
    await Promise.race([work, timeout]);
    return "ok";
  } catch {
    return "error";
  } finally {
    try {
      await client?.quit().catch(() => undefined);
      client?.disconnect();
    } catch {
      // best-effort cleanup only
    }
  }
}

export async function GET() {
  const env = process.env;
  const runtimeInfo = (await getGovernanceRuntime()).info();
  const rateLimit = getRateLimitConfig(env);
  const ai = getAiStatus(env);

  const redisUrl = env.REDIS_URL?.trim();
  const redis: RedisHealth = redisUrl ? await pingRedis(redisUrl) : "not_configured";

  const database: "ok" | "fallback" | "not_configured" =
    runtimeInfo.mode === "prisma" ? "ok" : env.DATABASE_URL?.trim() ? "fallback" : "not_configured";

  // Without a real AI key, analyze/handoff fail loudly (503) — surface that
  // as degraded instead of reporting a healthy-but-unusable deployment.
  // The test-only mock does not count as configured.
  const degraded = database !== "ok" || redis === "error" || !ai.configured;

  return NextResponse.json(
    {
      status: degraded ? "degraded" : "ok",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.max(0, Math.round((Date.now() - MODULE_LOADED_AT_MS) / 1000)),
      version: env.npm_package_version ?? "0.1.0",
      environment: env.NODE_ENV ?? "development",
      checks: {
        database,
        persistence: {
          mode: runtimeInfo.mode,
          ledgerKind: runtimeInfo.ledger.kind,
          ledgerDurable: runtimeInfo.ledger.durable,
          taskSource: runtimeInfo.taskSource,
        },
        redis,
        rateLimit: {
          enabled: rateLimit.enabled,
          store: rateLimit.store,
          trustProxyHeaders: rateLimit.trustProxyHeaders,
        },
        ai: {
          configured: ai.configured,
          provider: ai.provider,
          model: ai.model,
          mockEnabled: ai.mockEnabled,
        },
      },
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
