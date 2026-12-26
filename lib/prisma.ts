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

import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";

/** The application-wide Prisma client type (generated, engine-free). */
export type AppPrismaClient = PrismaClient;

const clients = new Map<string, PrismaClient>();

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
  return new PrismaClient({ adapter });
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
