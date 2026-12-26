// Centralized Prisma factory (lib/prisma.ts) with `@prisma/adapter-neon` and
// `@prisma/client` mocked out: the sandbox cannot reach Neon and none is
// needed — adapter construction, client caching, and missing-URL errors are
// fully observable through the mocks. This is the module every production
// PrismaClient creation now flows through (Cloudflare Edge compatibility).

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@prisma/adapter-neon", () => ({
  PrismaNeon: vi.fn(function (this: { config?: unknown }, config: unknown) {
    this.config = config;
    return this;
  }),
}));

vi.mock("@prisma/client", () => ({
  PrismaClient: vi.fn(function (this: { options?: unknown; $disconnect?: unknown }, options: unknown) {
    this.options = options;
    this.$disconnect = vi.fn(async () => undefined);
    return this;
  }),
}));

import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "@prisma/client";
import { createPrismaClient, disconnectPrismaClient, getPrismaClient } from "@lib/prisma";

const neonSpy = vi.mocked(PrismaNeon);
const clientSpy = vi.mocked(PrismaClient);

let urlCounter = 0;
function uniqueUrl(label: string): string {
  urlCounter += 1;
  return `postgresql://user:pass@ep-${label}-${urlCounter}-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require`;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createPrismaClient", () => {
  it("builds a PrismaNeon adapter from the connection string and hands it to PrismaClient", () => {
    const url = uniqueUrl("create");
    const client = createPrismaClient(url);

    expect(client).toBeDefined();
    expect(neonSpy).toHaveBeenCalledTimes(1);
    expect(neonSpy).toHaveBeenCalledWith({ connectionString: url });
    expect(clientSpy).toHaveBeenCalledTimes(1);

    const [options] = clientSpy.mock.calls[0] as unknown as [{ adapter: { config: unknown } }];
    expect(options.adapter).toEqual({ config: { connectionString: url } });
  });

  it("throws a clear error and constructs nothing when no connection string is given", () => {
    expect(() => createPrismaClient("")).toThrow(/DATABASE_URL/);
    expect(() => createPrismaClient("   ")).toThrow(/DATABASE_URL/);
    expect(neonSpy).not.toHaveBeenCalled();
    expect(clientSpy).not.toHaveBeenCalled();
  });
});

describe("getPrismaClient", () => {
  it("caches one shared client per connection string", () => {
    const url = uniqueUrl("cache");
    const first = getPrismaClient(url);
    const second = getPrismaClient(url);

    expect(second).toBe(first);
    expect(clientSpy).toHaveBeenCalledTimes(1);
  });

  it("creates a distinct client for a distinct connection string", () => {
    const a = getPrismaClient(uniqueUrl("alpha"));
    const b = getPrismaClient(uniqueUrl("beta"));

    expect(b).not.toBe(a);
    expect(clientSpy).toHaveBeenCalledTimes(2);
  });

  it("defaults to process.env.DATABASE_URL", () => {
    const url = uniqueUrl("env");
    vi.stubEnv("DATABASE_URL", url);
    try {
      expect(getPrismaClient()).toBeDefined();
      expect(neonSpy).toHaveBeenCalledWith({ connectionString: url });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("throws when DATABASE_URL is unset or blank (callers fail closed to their fallback)", () => {
    vi.stubEnv("DATABASE_URL", "");
    try {
      expect(() => getPrismaClient()).toThrow(/DATABASE_URL/);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(() => getPrismaClient("")).toThrow(/DATABASE_URL/);
    expect(() => getPrismaClient("  ")).toThrow(/DATABASE_URL/);
    expect(clientSpy).not.toHaveBeenCalled();
  });
});

describe("disconnectPrismaClient", () => {
  it("disconnects and evicts the cached client so the next call rebuilds it", async () => {
    const url = uniqueUrl("dispose");
    const first = getPrismaClient(url) as unknown as { $disconnect: ReturnType<typeof vi.fn> };

    await disconnectPrismaClient(url);
    expect(first.$disconnect).toHaveBeenCalledTimes(1);

    const second = getPrismaClient(url);
    expect(second).not.toBe(first);
    expect(clientSpy).toHaveBeenCalledTimes(2);
  });

  it("is a no-op for a connection string with no cached client", async () => {
    await expect(disconnectPrismaClient(uniqueUrl("unknown"))).resolves.toBeUndefined();
  });
});
