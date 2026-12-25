// Phase 5: rate limiter unit tests (in-memory store, config, IP resolution,
// Redis-unavailable fallback). The Redis *happy path* requires a live Redis
// and is exercised only where Redis is available (see PHASE_5_NOTES.md).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkRateLimit,
  getClientIp,
  getRateLimitConfig,
  RATE_LIMIT_DEFAULTS,
  resetRateLimitsForTests,
} from "@lib/security/rateLimit";

function req(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/projects/analyze", { method: "POST", headers });
}

const savedEnv: Record<string, string | undefined> = {};
const KEYS = [
  "RATE_LIMIT_ENABLED",
  "RATE_LIMIT_STORE",
  "RATE_LIMIT_TRUST_PROXY_HEADERS",
  "RATE_LIMIT_WINDOW_SECONDS",
  "RATE_LIMIT_ANALYZE_PER_MINUTE",
  "RATE_LIMIT_TASKS_PER_MINUTE",
  "REDIS_URL",
];

beforeEach(async () => {
  for (const k of KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  await resetRateLimitsForTests();
});

afterEach(async () => {
  for (const k of KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await resetRateLimitsForTests();
  vi.useRealTimers();
});

describe("getRateLimitConfig", () => {
  it("uses documented defaults when env is unset", () => {
    const cfg = getRateLimitConfig({} as unknown as NodeJS.ProcessEnv);
    expect(cfg.enabled).toBe(true);
    expect(cfg.store).toBe("memory");
    expect(cfg.trustProxyHeaders).toBe(false);
    expect(cfg.windowMs).toBe(60_000);
    expect(cfg.limits).toEqual(RATE_LIMIT_DEFAULTS);
  });

  it("parses overrides and rejects invalid values back to defaults", () => {
    const cfg = getRateLimitConfig({
      RATE_LIMIT_ENABLED: "false",
      RATE_LIMIT_STORE: "redis",
      RATE_LIMIT_TRUST_PROXY_HEADERS: "true",
      RATE_LIMIT_WINDOW_SECONDS: "30",
      RATE_LIMIT_ANALYZE_PER_MINUTE: "5",
      RATE_LIMIT_TASKS_PER_MINUTE: "not-a-number",
    } as unknown as NodeJS.ProcessEnv);
    expect(cfg.enabled).toBe(false);
    expect(cfg.store).toBe("redis");
    expect(cfg.trustProxyHeaders).toBe(true);
    expect(cfg.windowMs).toBe(30_000);
    expect(cfg.limits.analyze).toBe(5);
    expect(cfg.limits.tasks).toBe(RATE_LIMIT_DEFAULTS.tasks);
  });
});

describe("checkRateLimit (memory store)", () => {
  it("allows up to the limit, then denies with remaining=0 and a retry delay", async () => {
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "2";
    const r1 = await checkRateLimit(req(), "analyze");
    const r2 = await checkRateLimit(req(), "analyze");
    const r3 = await checkRateLimit(req(), "analyze");
    expect(r1).toMatchObject({ allowed: true, remaining: 1, store: "memory", limit: 2 });
    expect(r2).toMatchObject({ allowed: true, remaining: 0 });
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);
    expect(r3.resetAt).toBeGreaterThan(Date.now());
  });

  it("keeps buckets independent per bucket name", async () => {
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "1";
    process.env.RATE_LIMIT_TASKS_PER_MINUTE = "1";
    expect((await checkRateLimit(req(), "analyze")).allowed).toBe(true);
    expect((await checkRateLimit(req(), "analyze")).allowed).toBe(false);
    expect((await checkRateLimit(req(), "tasks")).allowed).toBe(true);
  });

  it("resets after the window elapses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "1";
    process.env.RATE_LIMIT_WINDOW_SECONDS = "60";
    expect((await checkRateLimit(req(), "analyze")).allowed).toBe(true);
    expect((await checkRateLimit(req(), "analyze")).allowed).toBe(false);
    vi.setSystemTime(new Date("2026-12-24T00:01:01Z"));
    expect((await checkRateLimit(req(), "analyze")).allowed).toBe(true);
  });

  it("RATE_LIMIT_ENABLED=false disables limiting entirely", async () => {
    process.env.RATE_LIMIT_ENABLED = "false";
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "1";
    for (let i = 0; i < 5; i++) {
      const r = await checkRateLimit(req(), "analyze");
      expect(r.allowed).toBe(true);
      expect(r.store).toBe("disabled");
    }
  });
});

describe("getClientIp", () => {
  it("ignores spoofable forwarded headers unless proxy trust is enabled", () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(getClientIp(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), env)).toBe("direct");
    const trusted = { RATE_LIMIT_TRUST_PROXY_HEADERS: "true" } as unknown as NodeJS.ProcessEnv;
    expect(getClientIp(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), trusted)).toBe("1.2.3.4");
    expect(getClientIp(req({ "x-real-ip": "9.9.9.9" }), trusted)).toBe("9.9.9.9");
    expect(getClientIp(req({ "x-forwarded-for": "not an ip!!" }), trusted)).toBe("direct");
  });

  it("separates buckets per forwarded IP when proxy trust is enabled", async () => {
    process.env.RATE_LIMIT_TRUST_PROXY_HEADERS = "true";
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "1";
    const a = req({ "x-forwarded-for": "203.0.113.1" });
    const b = req({ "x-forwarded-for": "203.0.113.2" });
    expect((await checkRateLimit(a, "analyze")).allowed).toBe(true);
    expect((await checkRateLimit(a, "analyze")).allowed).toBe(false);
    expect((await checkRateLimit(b, "analyze")).allowed).toBe(true);
  });
});

describe("redis store fallback", () => {
  it("falls back to the in-memory counter (never throws) when Redis is unreachable", async () => {
    process.env.RATE_LIMIT_STORE = "redis";
    process.env.RATE_LIMIT_ANALYZE_PER_MINUTE = "2";
    process.env.REDIS_URL = "redis://127.0.0.1:6399";
    const r1 = await checkRateLimit(req(), "analyze");
    expect(r1.allowed).toBe(true);
    expect(r1.store).toBe("redis-fallback-memory");
    const r2 = await checkRateLimit(req(), "analyze");
    expect(r2.allowed).toBe(true);
    const r3 = await checkRateLimit(req(), "analyze");
    expect(r3.allowed).toBe(false);
  }, 15_000);

  it("falls back to memory when store=redis but REDIS_URL is unset", async () => {
    process.env.RATE_LIMIT_STORE = "redis";
    delete process.env.REDIS_URL;
    const r = await checkRateLimit(req(), "tasks");
    expect(r.allowed).toBe(true);
    expect(r.store).toBe("redis-fallback-memory");
  });
});
