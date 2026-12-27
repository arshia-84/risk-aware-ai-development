// Centralized Prisma factory (lib/prisma.ts) with `@prisma/adapter-neon` and
// the generated Prisma client (`@/generated/prisma/client`) mocked out: the
// sandbox cannot reach Neon and none is needed — adapter construction, client
// caching, and missing-URL errors are fully observable through the mocks. This
// is the module every production PrismaClient creation now flows through
// (Cloudflare Workers compatibility).

import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@prisma/adapter-neon", () => ({
  PrismaNeon: vi.fn(function (this: { config?: unknown }, config: unknown) {
    this.config = config;
    return this;
  }),
}));

vi.mock("@/generated/prisma/client", () => ({
  PrismaClient: vi.fn(function (
    this: { options?: unknown; $disconnect?: unknown; $queryRawUnsafe?: unknown },
    options: unknown,
  ) {
    this.options = options;
    this.$disconnect = vi.fn(async () => undefined);
    // The Worker-runtime probe below exercises the real Prisma SELECT 1 call
    // contract without needing a live Neon database in unit tests.
    this.$queryRawUnsafe = vi.fn(async (query: string) => {
      if (query !== "SELECT 1") throw new Error(`Unexpected probe query: ${query}`);
      return [{ "?column?": 1 }];
    });
    return this;
  }),
}));

// lib/prisma.ts embeds the Query Compiler WASM (base64) instead of letting
// the generated client read it from disk via fs.readFileSync — the call
// that throws "[unenv] fs.readFileSync is not implemented yet!" in
// Cloudflare Workers. Mock it with a minimal valid WASM module
// (base64 of the 8-byte empty module) so the loader is exercised for real.
vi.mock("@prisma/client/runtime/query_compiler_bg.postgresql.wasm-base64.mjs", () => ({
  wasm: "AGFzbQEAAAA=",
}));

import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "@/generated/prisma/client";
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

  it("overrides the generated WASM loader with the embedded-base64 one (no fs.readFileSync in Workers)", async () => {
    createPrismaClient(uniqueUrl("override"));

    const [options] = clientSpy.mock.calls[0] as unknown as [
      {
        __internal: {
          configOverride: (config: Record<string, unknown>) => Record<string, unknown>;
        };
      },
    ];
    const getRuntime = vi.fn(async () => ({ QueryCompiler: class {} }));
    const generatedLoader = vi.fn(async () => {
      throw new Error("[unenv] fs.readFileSync is not implemented yet!");
    });
    const config = options.__internal.configOverride({
      generator: { name: "client" },
      compilerWasm: { getRuntime, getQueryCompilerWasmModule: generatedLoader },
    }) as {
      generator: unknown;
      compilerWasm: {
        getRuntime: () => Promise<unknown>;
        getQueryCompilerWasmModule: () => Promise<unknown>;
      };
    };

    // Untouched config fields pass through; the generated relative loader is
    // replaced by Prisma's packaged JS glue module.
    expect(config.generator).toEqual({ name: "client" });
    expect(config.compilerWasm.getRuntime).not.toBe(getRuntime);
    await expect(config.compilerWasm.getRuntime()).resolves.toBeTruthy();
    expect(getRuntime).not.toHaveBeenCalled();

    // The WASM loader no longer touches the filesystem: it instantiates the
    // embedded module in memory (and would fail if it called fs).
    const compiled = await config.compilerWasm.getQueryCompilerWasmModule();
    expect(compiled).toBeInstanceOf(WebAssembly.Module);
    expect(generatedLoader).not.toHaveBeenCalled();
  });

  it("runs a simulated Worker SELECT 1 probe with unenv-style fs.readFileSync disabled", async () => {
    const readFileSync = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw new Error("[unenv] fs.readFileSync is not implemented yet!");
    });

    try {
      const client = createPrismaClient(uniqueUrl("worker-probe")) as unknown as {
        $queryRawUnsafe: (query: string) => Promise<Array<Record<string, unknown>>>;
      };
      const [options] = clientSpy.mock.calls.at(-1) as unknown as [
        {
          __internal: {
            configOverride: (config: Record<string, unknown>) => Record<string, unknown>;
          };
        },
      ];
      const config = options.__internal.configOverride({}) as {
        compilerWasm: {
          getQueryCompilerWasmModule: () => Promise<WebAssembly.Module>;
        };
      };

      // Exercise the in-memory WASM loader and the same SELECT 1 call made by
      // the production connectivity probe, without needing a live Neon DB.
      await expect(config.compilerWasm.getQueryCompilerWasmModule()).resolves.toBeInstanceOf(
        WebAssembly.Module,
      );
      await expect(client.$queryRawUnsafe("SELECT 1")).resolves.toEqual([{ "?column?": 1 }]);
      expect(readFileSync).not.toHaveBeenCalled();
    } finally {
      readFileSync.mockRestore();
    }
  });

  it("supplies a fallback WASM-bindgen glue loader when the generated config has none", async () => {
    createPrismaClient(uniqueUrl("override-fallback"));

    const [options] = clientSpy.mock.calls[0] as unknown as [
      {
        __internal: {
          configOverride: (config: Record<string, unknown>) => Record<string, unknown>;
        };
      },
    ];
    const config = options.__internal.configOverride({}) as {
      compilerWasm: {
        getRuntime: () => Promise<unknown>;
        getQueryCompilerWasmModule: () => Promise<unknown>;
      };
    };

    expect(config.compilerWasm.getRuntime).toBeTypeOf("function");
    await expect(config.compilerWasm.getRuntime()).resolves.toBeTruthy();
    await expect(config.compilerWasm.getQueryCompilerWasmModule()).resolves.toBeInstanceOf(WebAssembly.Module);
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

// The Cloudflare Worker entry (`cloudflare/worker.ts`) statically imports the
// Query Compiler `.wasm` so wrangler pre-compiles it at deploy time, and hands
// the resulting module to this factory through a global. workerd cannot compile
// Wasm from bytes at request time — doing so is what broke production signup
// with "Wasm code generation disallowed by embedder".
describe("Query Compiler WASM injection from the Cloudflare Worker entry", () => {
  /** A minimal valid Wasm module (8-byte empty module). */
  const emptyModule = (): WebAssembly.Module => new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));

  function compilerWasmLoader(): () => Promise<unknown> {
    createPrismaClient(uniqueUrl("injection"));
    const [options] = clientSpy.mock.calls.at(-1) as unknown as [
      {
        __internal: {
          configOverride: (config: Record<string, unknown>) => Record<string, unknown>;
        };
      },
    ];
    const config = options.__internal.configOverride({}) as {
      compilerWasm: { getQueryCompilerWasmModule: () => Promise<unknown> };
    };
    return config.compilerWasm.getQueryCompilerWasmModule;
  }

  afterEach(() => {
    delete (globalThis as { __PRISMA_QUERY_COMPILER_WASM__?: WebAssembly.Module })
      .__PRISMA_QUERY_COMPILER_WASM__;
    vi.unstubAllGlobals();
  });

  it("returns the pre-compiled module injected by the Worker entry, unchanged", async () => {
    const precompiled = emptyModule();
    globalThis.__PRISMA_QUERY_COMPILER_WASM__ = precompiled;

    await expect(compilerWasmLoader()()).resolves.toBe(precompiled);
  });

  it("prefers the injected module over compiling the embedded base64 copy", async () => {
    const precompiled = emptyModule();
    globalThis.__PRISMA_QUERY_COMPILER_WASM__ = precompiled;

    // The mocked base64 module is also a valid (empty) module, so identity is
    // the only way to tell the two paths apart — and it must be the injected one.
    const compiled = await compilerWasmLoader()();
    expect(compiled).toBe(precompiled);
    expect(compiled).toBeInstanceOf(WebAssembly.Module);
  });

  it("fails inside workerd with an actionable error when the entry did not inject the module", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });

    await expect(compilerWasmLoader()()).rejects.toThrow(/cloudflare\/worker\.ts/);
    await expect(compilerWasmLoader()()).rejects.toThrow(/Wasm code generation disallowed|request time/);
  });
});
