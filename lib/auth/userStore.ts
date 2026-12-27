// Account storage for Auth.js (Phase 6).
//
// * Prisma (`User` table) when `DATABASE_URL` is set and the client is generated.
// * Otherwise `getAccountRepository()` resolves to `null` and signup/login fail
//   closed (signup → 503, login → "invalid credentials"). There is deliberately no
//   file-based account fallback: accounts with password hashes must not be written
//   to disk by a demo fallback.
//
// The Prisma client comes from the centralized, Edge-compatible factory in
// `lib/prisma.ts` (Neon serverless driver adapter + Rust-free client engine)
// and is typed structurally (same approach as `lib/audit/prismaStore.ts`).

import {
  EmailTakenError,
  UsernameTakenError,
  type AccountRecord,
  type AccountRepository,
  type NewAccount,
} from "./accounts";
import { normalizeRole } from "./rbac";

export interface PrismaUserClient {
  user: {
    /** `where` accepts `email` or (Phase P1) `username` — both unique columns. */
    findUnique(args: { where: { email: string } | { username: string } }): Promise<unknown>;
    create(args: { data: NewAccount }): Promise<unknown>;
  };
}

interface PrismaUserRow {
  id?: unknown;
  email?: unknown;
  username?: unknown;
  name?: unknown;
  role?: unknown;
  passwordHash?: unknown;
}

/** Prisma P2002 target, either `["username"]` or the constraint name string. */
function uniqueViolationField(error: unknown): "username" | "email" | null {
  const meta = (error as { meta?: { target?: unknown } } | null)?.meta;
  const target = meta?.target;
  const text = Array.isArray(target) ? target.join(",") : typeof target === "string" ? target : "";
  if (text.includes("username")) return "username";
  if (text.includes("email")) return "email";
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string") {
    if (message.includes("username")) return "username";
    if (message.includes("email")) return "email";
  }
  return null;
}

function parseRow(row: unknown): AccountRecord | null {
  if (!row || typeof row !== "object") return null;
  const data = row as PrismaUserRow;
  const role = normalizeRole(data.role);
  if (typeof data.id !== "string" || typeof data.email !== "string" || !role) return null;
  return {
    id: data.id,
    email: data.email,
    username: typeof data.username === "string" ? data.username : null,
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
    async findByUsername(username) {
      return parseRow(await client.user.findUnique({ where: { username } }));
    },
    async create(account) {
      try {
        const row = parseRow(await client.user.create({ data: account }));
        if (!row) throw new Error("Prisma returned an unreadable user row.");
        return row;
      } catch (error) {
        // Prisma unique-constraint violation on `User.email` or `User.username`.
        if ((error as { code?: unknown } | null)?.code === "P2002") {
          if (uniqueViolationField(error) === "username") throw new UsernameTakenError();
          throw new EmailTakenError();
        }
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
    async findByUsername(username) {
      return records.find((record) => record.username === username) ?? null;
    },
    async create(account) {
      if (records.some((record) => record.email === account.email)) throw new EmailTakenError();
      if (account.username && records.some((record) => record.username === account.username)) {
        throw new UsernameTakenError();
      }
      sequence += 1;
      const record: AccountRecord = {
        id: `user_mem_${sequence}`,
        email: account.email,
        username: account.username,
        name: account.name,
        role: account.role,
        passwordHash: account.passwordHash,
      };
      records.push(record);
      return record;
    },
  };
}

let override: AccountRepository | null | undefined;

/** Test seam: force a repository (`null` = "no database"); `undefined` restores discovery. */
export function setAccountRepositoryForTests(repository: AccountRepository | null | undefined): void {
  override = repository;
}

async function createPrismaRepository(): Promise<AccountRepository | null> {
  try {
    // Dynamic import (inside the try) so a missing/un-generated Prisma client
    // fails closed to "no database" instead of crashing module load. The
    // shared client itself is created/cached by `lib/prisma.ts`.
    const { getPrismaClient } = await import("../prisma");
    const client = getPrismaClient() as unknown as PrismaUserClient;
    return createPrismaAccountRepository(client);
  } catch {
    // Prisma client not generated, DATABASE_URL unset, or adapter unavailable.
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
