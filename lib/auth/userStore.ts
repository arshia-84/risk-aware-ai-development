// Account storage for Auth.js (Phase 6).
//
// * Prisma (`User` table) when `DATABASE_URL` is set and the client is generated.
// * Otherwise `getAccountRepository()` resolves to `null` and signup/login fail
//   closed (signup → 503, login → "invalid credentials"). There is deliberately no
//   file-based account fallback: accounts with password hashes must not be written
//   to disk by a demo fallback.
//
// The Prisma client is typed structurally (same approach as
// `lib/audit/prismaStore.ts`) so the code compiles before `prisma generate`.

import { EmailTakenError, type AccountRecord, type AccountRepository, type NewAccount } from "./accounts";
import { normalizeRole } from "./rbac";

export interface PrismaUserClient {
  user: {
    findUnique(args: { where: { email: string } }): Promise<unknown>;
    create(args: { data: NewAccount }): Promise<unknown>;
  };
}

interface PrismaUserRow {
  id?: unknown;
  email?: unknown;
  name?: unknown;
  role?: unknown;
  passwordHash?: unknown;
}

function parseRow(row: unknown): AccountRecord | null {
  if (!row || typeof row !== "object") return null;
  const data = row as PrismaUserRow;
  const role = normalizeRole(data.role);
  if (typeof data.id !== "string" || typeof data.email !== "string" || !role) return null;
  return {
    id: data.id,
    email: data.email,
    name: typeof data.name === "string" ? data.name : null,
    role,
    passwordHash: typeof data.passwordHash === "string" ? data.passwordHash : null,
  };
}

export function createPrismaAccountRepository(client: PrismaUserClient): AccountRepository {
  return {
    async findByEmail(email) {
      return parseRow(await client.user.findUnique({ where: { email } }));
    },
    async create(account) {
      try {
        const row = parseRow(await client.user.create({ data: account }));
        if (!row) throw new Error("Prisma returned an unreadable user row.");
        return row;
      } catch (error) {
        // Prisma unique-constraint violation on `User.email`.
        if ((error as { code?: unknown } | null)?.code === "P2002") throw new EmailTakenError();
        throw error;
      }
    },
  };
}

/** In-memory repository for tests and in-process route tests only. */
export function createMemoryAccountRepository(initial: AccountRecord[] = []): AccountRepository & {
  readonly records: AccountRecord[];
} {
  const records = [...initial];
  let sequence = 0;
  return {
    records,
    async findByEmail(email) {
      return records.find((record) => record.email === email) ?? null;
    },
    async create(account) {
      if (records.some((record) => record.email === account.email)) throw new EmailTakenError();
      sequence += 1;
      const record: AccountRecord = {
        id: `user_mem_${sequence}`,
        email: account.email,
        name: account.name,
        role: account.role,
        passwordHash: account.passwordHash,
      };
      records.push(record);
      return record;
    },
  };
}

const PRISMA_GLOBAL_KEY = "__raad_auth_prisma_client__";

// Cached on globalThis so dev hot-reloads do not open a new connection pool each time.
type GlobalWithPrisma = typeof globalThis & { [PRISMA_GLOBAL_KEY]?: PrismaUserClient };

let override: AccountRepository | null | undefined;

/** Test seam: force a repository (`null` = "no database"); `undefined` restores discovery. */
export function setAccountRepositoryForTests(repository: AccountRepository | null | undefined): void {
  override = repository;
}

async function createPrismaRepository(): Promise<AccountRepository | null> {
  try {
    const globalScope = globalThis as GlobalWithPrisma;
    if (!globalScope[PRISMA_GLOBAL_KEY]) {
      const { PrismaClient } = await import("@prisma/client");
      globalScope[PRISMA_GLOBAL_KEY] = new PrismaClient() as unknown as PrismaUserClient;
    }
    return createPrismaAccountRepository(globalScope[PRISMA_GLOBAL_KEY]);
  } catch {
    // Prisma client not generated, or the package is unavailable.
    return null;
  }
}

let discovered: Promise<AccountRepository | null> | null = null;

/**
 * Returns the account repository, or `null` when no database is configured or
 * reachable. Never throws.
 */
export async function getAccountRepository(env: NodeJS.ProcessEnv = process.env): Promise<AccountRepository | null> {
  if (override !== undefined) return override;
  if (!env.DATABASE_URL?.trim()) return null;
  discovered ??= createPrismaRepository();
  return discovered;
}
