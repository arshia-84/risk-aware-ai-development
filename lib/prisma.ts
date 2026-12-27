// Centralized Prisma client (Cloudflare Workers-compatible).
//
// This module is the ONLY place in the codebase that instantiates
// `PrismaClient`. Every consumer (auth account store, governance runtime,
// seed script) goes through `getPrismaClient()` / `createPrismaClient()` here.
//
// Why this shape:
//   * `prisma/schema.prisma` sets `engineType = "client"`, so the generated
//     client is pure JavaScript (a WASM query compiler) with NO Rust engine
//     binary — the default binary engine cannot run in Cloudflare Workers
//     (no native binaries/filesystem there, even with `nodejs_compat`),
//     which is what made signup/login fail in production
//     ("Account storage is unavailable" / HTTP 500).
//   * With the client engine, Prisma talks to PostgreSQL through a *driver
//     adapter*. We use `@prisma/adapter-neon`, which drives Neon's serverless
//     driver (@neondatabase/serverless) over HTTP/WebSocket — both available
//     in Cloudflare Workers (with the `nodejs_compat` flag) and in
//     Node >= 22 (global WebSocket) for local dev and the seed script.
//   * The generated Node entry point loads the Query Compiler WASM with
//     `fs.readFileSync(query_compiler_bg.wasm)`. Workers has no filesystem:
//     under `nodejs_compat` the unenv polyfill throws
//     "[unenv] fs.readFileSync is not implemented yet!" on the first query
//     (signup was the first DB-backed request to hit it). Whether a bundler
//     resolves the generated client's `workerd` entry (which imports a bare
//     `.wasm` file that neither OpenNext's tracer nor esbuild reliably
//     emits) is outside our control, so `createPrismaClient` overrides the
//     generated `compilerWasm` loader via Prisma's `configOverride` hook:
//     the compiler WASM is embedded as base64 (shipped with @prisma/client
//     itself) and instantiated in memory — no filesystem, no bare `.wasm`
//     import, identical behavior in Node and Workers.
//   * The connection string comes from `DATABASE_URL` (the POOLED Neon
//     endpoint). Migrations/introspection use the direct (unpooled) string
//     via `directUrl = env("DIRECT_URL")` in the schema and are run locally
//     with the Prisma CLI — never from Cloudflare (see DEPLOYMENT.md).
//
// Clients are cached per connection string so dev hot-reloads and repeated
// calls reuse one client instead of opening a new pool per request. Callers
// that need the "no database configured" fallback keep their existing
// try/catch around this module (it throws synchronously on a missing URL,
// and its failed dynamic import is caught by the caller).

import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
// The Query Compiler WASM for PostgreSQL, embedded as base64 by
// @prisma/client itself (the same module its edge runtime uses). Importing
// it is a plain string constant — no filesystem access, in any bundler.
import { wasm as queryCompilerWasmBase64 } from "@prisma/client/runtime/query_compiler_bg.postgresql.wasm-base64.mjs";

/** The application-wide Prisma client type (generated, engine-free). */
export type AppPrismaClient = PrismaClient;

const clients = new Map<string, PrismaClient>();

/**
 * Structural subset of the generated client's internal config — only the
 * `compilerWasm` loader slots we override. (`configOverride` is typed in
 * the runtime's `PrismaClientOptions`, but @prisma/client's generated
 * options type omits `__internal`, so the options object is cast below.)
 */
type GeneratedClientConfig = {
  compilerWasm?: {
    getRuntime: () => Promise<unknown>;
    getQueryCompilerWasmModule: () => Promise<unknown>;
  };
  [field: string]: unknown;
};

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") {
    return Uint8Array.from(Buffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

let queryCompilerWasmModule: Promise<WebAssembly.Module> | undefined;

/**
 * Loads the Query Compiler WASM from the embedded base64 copy. Replaces the
 * generated loader's `fs.readFileSync(...query_compiler_bg.wasm)`, which
 * throws under Workers' unenv `node:fs` polyfill. Compiled once per isolate.
 */
function loadQueryCompilerWasmModule(): Promise<WebAssembly.Module> {
  queryCompilerWasmModule ??= Promise.resolve().then(
    () => new WebAssembly.Module(decodeBase64ToBytes(queryCompilerWasmBase64)),
  );
  return queryCompilerWasmModule;
}

/**
 * Fallback WASM-bindgen glue loader, used only if a generated entry point
 * arrives without `compilerWasm.getRuntime` (e.g. the edge entry). The
 * default generated entry supplies its own relative require, which the
 * bundlers already resolve and trace.
 */
async function loadQueryCompilerRuntime(): Promise<unknown> {
  const glue = (await import("@prisma/client/runtime/query_compiler_bg.postgresql.js")) as {
    default?: unknown;
  };
  return glue.default ?? glue;
}

function requireConnectionString(connectionString: string | undefined, caller: string): string {
  const url = connectionString?.trim();
  if (!url) {
    throw new Error(
      `${caller}: a PostgreSQL connection string is required — set DATABASE_URL (pooled) for the app, ` +
        `or DIRECT_URL/DATABASE_URL for local migrations and seeding.`,
    );
  }
  return url;
}

/**
 * Creates a fresh Workers-compatible Prisma client for `connectionString`
 * (not cached). Used by the seed script, which manages its own lifecycle.
 */
export function createPrismaClient(connectionString: string): AppPrismaClient {
  const url = requireConnectionString(connectionString, "createPrismaClient");
  const adapter = new PrismaNeon({ connectionString: url });
  // `__internal.configOverride` is Prisma's own hook for adjusting the
  // generated client config (typed in the runtime options). We use it to
  // swap the Query Compiler WASM loader for the embedded-base64 one — see
  // the module header. The `as unknown as` cast is needed because the
  // generated `PrismaClientOptions` type does not declare `__internal`.
  const options = {
    adapter,
    __internal: {
      configOverride: (config: GeneratedClientConfig): GeneratedClientConfig => ({
        ...config,
        compilerWasm: {
          getRuntime: config.compilerWasm?.getRuntime ?? loadQueryCompilerRuntime,
          getQueryCompilerWasmModule: loadQueryCompilerWasmModule,
        },
      }),
    },
  };
  return new PrismaClient(options as unknown as Prisma.PrismaClientOptions);
}

/**
 * Returns the shared Prisma client for `connectionString` (defaults to
 * `process.env.DATABASE_URL`), creating it on first use. Throws when no
 * connection string is configured — callers that treat "no database" as a
 * documented fallback catch this (see `lib/auth/userStore.ts` and
 * `lib/governance/runtime.ts`).
 */
export function getPrismaClient(connectionString: string | undefined = process.env.DATABASE_URL): AppPrismaClient {
  const url = requireConnectionString(connectionString, "getPrismaClient");
  let client = clients.get(url);
  if (!client) {
    client = createPrismaClient(url);
    clients.set(url, client);
  }
  return client;
}

/**
 * Disconnects and forgets the cached client for `connectionString`, so a
 * later `getPrismaClient()` call builds a fresh one. Used by the governance
 * runtime when the connectivity probe fails, mirroring the previous
 * disconnect-on-failure behavior of the per-call-site clients.
 */
export async function disconnectPrismaClient(connectionString: string): Promise<void> {
  const url = connectionString.trim();
  const client = clients.get(url);
  if (!client) return;
  clients.delete(url);
  await client.$disconnect();
}
