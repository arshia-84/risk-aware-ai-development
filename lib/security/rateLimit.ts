// Rate limiting for the public/mutating API surface (Phase 5 hardening).
//
// Design:
//   * Fixed-window counters keyed by `bucket + client IP`.
//   * Default store is in-memory (`RATE_LIMIT_STORE=memory`, the default):
//     correct for a single instance (local dev, single VM/container, tests)
//     and free of extra infrastructure. On multi-instance/serverless
//     deployments each instance counts independently, so the effective limit
//     is `limit × instance count` — set `RATE_LIMIT_STORE=redis` together
//     with `REDIS_URL` for a shared counter.
//   * Redis failures (unreachable, timeouts) fall back to the in-memory
//     counter and are reported via `store: "redis-fallback-memory"` instead
//     of failing the request: availability of the governance flow must not
//     depend on the rate-limit store, and the fallback is never silent in
//     logs/health output (see GET /api/health).
//   * Client IP comes from `x-forwarded-for` / `x-real-ip` ONLY when
//     `RATE_LIMIT_TRUST_PROXY_HEADERS=true` (the deployment platform —
//     Vercel, Railway, Fly, Render, a reverse proxy — must be overwriting
//     those headers; otherwise any client could spoof its IP and rotate
//     buckets). Without the flag every caller shares the `direct` bucket.
//
// Every limit is overridable via environment (see `.env.example`):
//   RATE_LIMIT_ENABLED=false                 disable entirely (tests only)
//   RATE_LIMIT_STORE=memory|redis            default memory
//   RATE_LIMIT_WINDOW_SECONDS=60             default 60
//   RATE_LIMIT_ANALYZE_PER_MINUTE=30         POST /api/projects/analyze
//   RATE_LIMIT_ANALYZE_STREAM_PER_MINUTE=20  POST /api/projects/analyze/stream
//   RATE_LIMIT_TASKS_PER_MINUTE=120          POST /api/tasks/[id]/*
//   RATE_LIMIT_AUDIT_PER_MINUTE=120          GET  /api/projects/[id]/audit
//   RATE_LIMIT_AUTH_PER_MINUTE=30            POST /api/auth/signup, /api/auth/callback/credentials
//   RATE_LIMIT_REVIEWER_REQUEST_PER_MINUTE=5 POST /api/projects/[id]/reviewer-request (per project)
//   RATE_LIMIT_USERNAME_PER_HOUR=5           PUT /api/user/username (per user, 1-hour window)
//   RATE_LIMIT_TRUST_PROXY_HEADERS=true      honour X-Forwarded-For

import { NextResponse } from "next/server";
import { loadNodeBuiltin, safeCwd } from "../nodeBuiltins";

export type RateLimitBucket =
  | "analyze"
  | "analyze-stream"
  | "tasks"
  | "audit"
  | "auth"
  | "reviewer-request"
  | "username";

export type RateLimitStoreKind = "memory" | "redis" | "redis-fallback-memory" | "disabled";

export interface RateLimitConfig {
  enabled: boolean;
  store: "memory" | "redis";
  trustProxyHeaders: boolean;
  /** Default window (RATE_LIMIT_WINDOW_SECONDS) used by most buckets. */
  windowMs: number;
  limits: Record<RateLimitBucket, number>;
  /** Per-bucket windows: `username` is limited per HOUR, everything else per `windowMs`. */
  windowsMs: Record<RateLimitBucket, number>;
}

export interface RateLimitResult {
  allowed: boolean;
  bucket: RateLimitBucket;
  limit: number;
  remaining: number;
  /** Epoch ms at which the current window resets. */
  resetAt: number;
  retryAfterSeconds: number;
  store: RateLimitStoreKind;
}

export const RATE_LIMIT_DEFAULTS: Record<RateLimitBucket, number> = {
  analyze: 30,
  "analyze-stream": 20,
  tasks: 120,
  audit: 120,
  auth: 30,
  // Phase P2: POST /api/projects/[id]/reviewer-request is limited per project
  // (keySuffix = project id), 5/min by default.
  "reviewer-request": 5,
  // Phase P4: PUT /api/user/username, 5 changes per hour per user.
  username: 5,
};

/** Window length per bucket, before env overrides (ms). */
export const RATE_LIMIT_WINDOWS_MS: Record<RateLimitBucket, number> = {
  analyze: 60_000,
  "analyze-stream": 60_000,
  tasks: 60_000,
  audit: 60_000,
  auth: 60_000,
  "reviewer-request": 60_000,
  username: 3_600_000,
};

const REDIS_TIMEOUT_MS = 500;

function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function parseBoolean(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true" || (value ?? "").trim() === "1";
}

export function getRateLimitConfig(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  const enabled = (env.RATE_LIMIT_ENABLED ?? "").trim().toLowerCase() !== "false";
  const store = (env.RATE_LIMIT_STORE ?? "memory").trim().toLowerCase() === "redis" ? "redis" : "memory";
  const windowMs = parsePositiveInt(env.RATE_LIMIT_WINDOW_SECONDS, 60, 3600) * 1000;
  return {
    enabled,
    store,
    trustProxyHeaders: parseBoolean(env.RATE_LIMIT_TRUST_PROXY_HEADERS),
    windowMs,
    limits: {
      analyze: parsePositiveInt(env.RATE_LIMIT_ANALYZE_PER_MINUTE, RATE_LIMIT_DEFAULTS.analyze, 100_000),
      "analyze-stream": parsePositiveInt(
        env.RATE_LIMIT_ANALYZE_STREAM_PER_MINUTE,
        RATE_LIMIT_DEFAULTS["analyze-stream"],
        100_000,
      ),
      tasks: parsePositiveInt(env.RATE_LIMIT_TASKS_PER_MINUTE, RATE_LIMIT_DEFAULTS.tasks, 100_000),
      audit: parsePositiveInt(env.RATE_LIMIT_AUDIT_PER_MINUTE, RATE_LIMIT_DEFAULTS.audit, 100_000),
      auth: parsePositiveInt(env.RATE_LIMIT_AUTH_PER_MINUTE, RATE_LIMIT_DEFAULTS.auth, 100_000),
      "reviewer-request": parsePositiveInt(
        env.RATE_LIMIT_REVIEWER_REQUEST_PER_MINUTE,
        RATE_LIMIT_DEFAULTS["reviewer-request"],
        100_000,
      ),
      username: parsePositiveInt(env.RATE_LIMIT_USERNAME_PER_HOUR, RATE_LIMIT_DEFAULTS.username, 100_000),
    },
    // Only `username` has a non-default window (per hour); the rest follow the
    // configured fixed window.
    windowsMs: {
      analyze: windowMs,
      "analyze-stream": windowMs,
      tasks: windowMs,
      audit: windowMs,
      auth: windowMs,
      "reviewer-request": windowMs,
      username: parsePositiveInt(env.RATE_LIMIT_USERNAME_WINDOW_SECONDS, RATE_LIMIT_WINDOWS_MS.username / 1000, 86_400) * 1000,
    },
  };
}

const IPISH = /^[0-9a-fA-F:.]{1,64}$/;

/**
 * Resolves the client IP for rate-limit keying. Forwarded headers are only
 * honoured behind a trusted proxy (`RATE_LIMIT_TRUST_PROXY_HEADERS=true`);
 * otherwise all callers share the `direct` bucket (never spoofable).
 */
export function getClientIp(request: Request, env: NodeJS.ProcessEnv = process.env): string {
  const config = getRateLimitConfig(env);
  if (config.trustProxyHeaders) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim() ?? "";
      if (IPISH.test(first)) return first;
    }
    const realIp = request.headers.get("x-real-ip")?.trim() ?? "";
    if (IPISH.test(realIp)) return realIp;
  }
  return "direct";
}

// ---------------------------------------------------------------------------
// In-memory store (shared across Next.js route chunks via globalThis)
// ---------------------------------------------------------------------------

interface MemoryBucket {
  count: number;
  resetAt: number;
}

const MEMORY_KEY = "__raad_rate_limit_buckets__";
const REDIS_KEY = "__raad_rate_limit_redis__";

type RateLimitGlobals = typeof globalThis & {
  [MEMORY_KEY]?: Map<string, MemoryBucket>;
  [REDIS_KEY]?: { url: string; client: unknown } | null;
};

function memoryBuckets(): Map<string, MemoryBucket> {
  const globals = globalThis as RateLimitGlobals;
  if (!globals[MEMORY_KEY]) globals[MEMORY_KEY] = new Map();
  return globals[MEMORY_KEY];
}

/** Test seam: clears all in-memory buckets and drops any cached Redis client. */
export async function resetRateLimitsForTests(): Promise<void> {
  memoryBuckets().clear();
  const globals = globalThis as RateLimitGlobals;
  const cached = globals[REDIS_KEY];
  globals[REDIS_KEY] = null;
  const client = cached?.client as { disconnect?: () => void } | undefined;
  try {
    client?.disconnect?.();
  } catch {
    // best-effort cleanup only
  }
}

function checkMemory(key: string, limit: number, windowMs: number, now: number): RateLimitResult & { bucket: RateLimitBucket } {
  const buckets = memoryBuckets();
  // Opportunistic sweep so a long-lived process does not accumulate buckets.
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  }
  let entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    buckets.set(key, entry);
  }
  entry.count += 1;
  const allowed = entry.count <= limit;
  return {
    allowed,
    bucket: key.split(":")[0] as RateLimitBucket,
    limit,
    remaining: Math.max(0, limit - entry.count),
    resetAt: entry.resetAt,
    retryAfterSeconds: Math.max(0, Math.ceil((entry.resetAt - now) / 1000)),
    store: "memory",
  };
}

// ---------------------------------------------------------------------------
// Redis store (shared counters across instances) with memory fallback
// ---------------------------------------------------------------------------

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Structural subset of an ioredis client actually used by this module. */
export interface RedisClientLike {
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  disconnect(): void;
  on(event: string, listener: () => void): unknown;
}

export type RedisConstructorLike = new (url: string, options: Record<string, unknown>) => RedisClientLike;

// ioredis is loaded exclusively through Node's own module loader
// (`node:module`'s `createRequire`, reached via `lib/nodeBuiltins.ts`), never
// through a static or dynamic `import` specifier. That is deliberate: the
// bundlers in the Cloudflare build fail on a literal specifier — webpack
// cannot resolve ioredis' Node core deps (`dns`/`net`/`tls`) for the
// Workers/Edge-style bundles, and the OpenNext esbuild pass reports
// `Could not resolve "ioredis"` for scripted imports alike. A
// `createRequire` call is invisible to them, so they bundle the *loader*.
// In the Workers runtime there is no usable Node module loader for ioredis
// (its `dns`/`net`/`tls` deps cannot run in workerd), so this throws and
// callers fall back exactly as documented in DEPLOYMENT.md (in-memory
// counter here, `redis: "error"` in /api/health); Redis-backed limiting is
// a Node/Docker feature.
interface NodeModuleBuiltin {
  createRequire?: (filename: string) => (id: string) => unknown;
}

function currentModuleFilename(): string {
  try {
    // Present in webpack's CJS server chunks and in vite-node; absent in
    // Workers, where the cwd-based fallback below is never reached because
    // `loadNodeBuiltin("node:module")` already returned null.
    return typeof __filename === "string" && __filename ? __filename : `${safeCwd()}/package.json`;
  } catch {
    return `${safeCwd()}/package.json`;
  }
}

/** Loads the ioredis constructor through Node's loader; throws off-Node. */
export async function loadRedisConstructor(): Promise<RedisConstructorLike> {
  const moduleBuiltin = loadNodeBuiltin("node:module") as NodeModuleBuiltin | null;
  if (!moduleBuiltin?.createRequire) {
    throw new Error('ioredis unavailable: no Node module loader in this runtime (Workers); use RATE_LIMIT_STORE=memory.');
  }
  const requireRedis = moduleBuiltin.createRequire(currentModuleFilename());
  const loaded: unknown = requireRedis("ioredis");
  const ctor = (loaded as { default?: RedisConstructorLike })?.default ?? (loaded as RedisConstructorLike);
  if (typeof ctor !== "function") throw new Error("ioredis unavailable: unexpected module shape.");
  return ctor;
}

async function getRedisClient(url: string): Promise<{ incr(key: string): Promise<number>; pttl(key: string): Promise<number>; expire(key: string, seconds: number): Promise<unknown>; disconnect(): void }> {
  const globals = globalThis as RateLimitGlobals;
  const cached = globals[REDIS_KEY];
  if (cached && cached.url === url) return cached.client as never;
  const Redis = await loadRedisConstructor();
  const client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    connectTimeout: 300,
  });
  client.on("error", () => undefined);
  globals[REDIS_KEY] = { url, client };
  return client;
}

async function dropRedisClient(): Promise<void> {
  const globals = globalThis as RateLimitGlobals;
  const cached = globals[REDIS_KEY];
  globals[REDIS_KEY] = null;
  try {
    (cached?.client as { disconnect?: () => void } | undefined)?.disconnect?.();
  } catch {
    // best-effort cleanup only
  }
}

async function checkRedis(
  key: string,
  bucket: RateLimitBucket,
  limit: number,
  windowMs: number,
  redisUrl: string,
): Promise<RateLimitResult> {
  const client = await getRedisClient(redisUrl);
  const work = (async () => {
    const count = await client.incr(key);
    let pttl = await client.pttl(key);
    if (count === 1 || pttl < 0) {
      await client.expire(key, Math.ceil(windowMs / 1000));
      pttl = windowMs;
    }
    return { count, pttl };
  })();
  const { count, pttl } = await withTimeout(work, REDIS_TIMEOUT_MS, "rate-limit redis check");
  const now = Date.now();
  const resetAt = now + Math.max(pttl, 0);
  return {
    allowed: count <= limit,
    bucket,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt,
    retryAfterSeconds: Math.max(0, Math.ceil((resetAt - now) / 1000)),
    store: "redis",
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Checks (and consumes one unit of) the rate limit for `bucket`.
 * Never throws for Redis problems — those degrade to the memory store.
 */
export async function checkRateLimit(
  request: Request,
  bucket: RateLimitBucket,
  env: NodeJS.ProcessEnv = process.env,
  keySuffix?: string,
): Promise<RateLimitResult> {
  const config = getRateLimitConfig(env);
  const limit = config.limits[bucket];
  // Phase P4: per-bucket window (username changes are limited per hour).
  const windowMs = config.windowsMs[bucket] ?? config.windowMs;
  const now = Date.now();

  if (!config.enabled) {
    return {
      allowed: true,
      bucket,
      limit,
      remaining: limit,
      resetAt: now + windowMs,
      retryAfterSeconds: 0,
      store: "disabled",
    };
  }

  const ip = getClientIp(request, env);
  // Phase P2: callers may key a bucket by something other than the client IP
  // (reviewer requests are limited per project id).
  const key = `${bucket}:${keySuffix ?? ip}`;

  if (config.store === "redis") {
    const redisUrl = env.REDIS_URL?.trim();
    if (redisUrl) {
      try {
        return await checkRedis(key, bucket, limit, windowMs, redisUrl);
      } catch (error) {
        // Fail open to the local counter, but never silently: surface it.
        console.warn(
          `[rate-limit] redis store unavailable (${error instanceof Error ? error.message : String(error)}); falling back to in-memory counter for bucket "${bucket}".`,
        );
        await dropRedisClient();
        const fallback = checkMemory(key, limit, windowMs, now);
        return { ...fallback, bucket, store: "redis-fallback-memory" };
      }
    }
    // redis requested but not configured: same documented fallback.
    console.warn(`[rate-limit] RATE_LIMIT_STORE=redis but REDIS_URL is not set; using in-memory counter for bucket "${bucket}".`);
    const fallback = checkMemory(key, limit, windowMs, now);
    return { ...fallback, bucket, store: "redis-fallback-memory" };
  }

  const result = checkMemory(key, limit, windowMs, now);
  return { ...result, bucket };
}

/** Consistently-shaped HTTP 429 response with standard rate-limit headers. */
export function rateLimitExceededResponse(result: RateLimitResult): NextResponse {
  const resetIso = new Date(result.resetAt).toISOString();
  return NextResponse.json(
    {
      error: "Too many requests. Please retry after the rate-limit window resets.",
      code: "RATE_LIMITED",
      retryAfterSeconds: result.retryAfterSeconds,
      limit: result.limit,
      remaining: 0,
      resetAt: resetIso,
    },
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": String(result.retryAfterSeconds),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": resetIso,
      },
    },
  );
}
