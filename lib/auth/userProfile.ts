// Self-service user profile operations (Phase P4).
//
// Two profile fields are user-editable:
//
//   * `username`              — PUT /api/user/username. Unique (`User.username
//                               @unique`), used to address reviewer requests
//                               (`@username`) and to match inbox rows.
//                               Historical `ReviewRequest.reviewerUsername`
//                               values are immutable snapshots and are never
//                               rewritten; inbox matching prefers
//                               `reviewerId` where it is available.
//   * `availableAsReviewer`   — PATCH /api/user/availability, and stamped on
//                               the accept path when a reviewer ticks the
//                               opt-in checkbox (a developer must).
//
// Storage mirrors `lib/auth/userStore.ts`: a structural Prisma client when
// `DATABASE_URL` is configured (built through the centralized `lib/prisma.ts`
// factory), and an in-memory store for unit/route tests. With no database the
// store resolves to `null` and the endpoints answer 503 — profile writes are
// never silently dropped, exactly like signup.

import { UsernameTakenError } from "./accounts";
import { normalizeRole, type Role } from "./rbac";
import { normalizeUsername } from "./validation";

export interface UserProfileRecord {
  id: string;
  email: string;
  username: string | null;
  name: string | null;
  role: Role;
  /** Phase P4 opt-in: may this user act as a project's security reviewer? */
  availableAsReviewer: boolean;
}

export interface UserProfileStore {
  findById(id: string): Promise<UserProfileRecord | null>;
  findByUsername(username: string): Promise<UserProfileRecord | null>;
  /** Throws `UsernameTakenError` when another row already owns the handle. */
  updateUsername(id: string, username: string): Promise<UserProfileRecord>;
  setAvailableAsReviewer(id: string, available: boolean): Promise<UserProfileRecord>;
}

/** Structural subset of the generated Prisma client used here. */
export interface PrismaUserProfileClient {
  user: {
    findUnique(args: { where: Record<string, unknown> }): Promise<unknown>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
}

function parseRow(row: unknown): UserProfileRecord | null {
  if (!row || typeof row !== "object") return null;
  const data = row as {
    id?: unknown;
    email?: unknown;
    username?: unknown;
    name?: unknown;
    role?: unknown;
    availableAsReviewer?: unknown;
  };
  const role = normalizeRole(data.role);
  if (typeof data.id !== "string" || typeof data.email !== "string" || !role) return null;
  return {
    id: data.id,
    email: data.email,
    username: typeof data.username === "string" && data.username ? normalizeUsername(data.username) : null,
    name: typeof data.name === "string" ? data.name : null,
    role,
    availableAsReviewer: data.availableAsReviewer === true,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

export function createPrismaUserProfileStore(client: PrismaUserProfileClient): UserProfileStore {
  async function read(row: unknown): Promise<UserProfileRecord> {
    const parsed = parseRow(row);
    if (!parsed) throw new Error("Prisma returned an unreadable user row.");
    return parsed;
  }

  return {
    async findById(id) {
      return parseRow(await client.user.findUnique({ where: { id } }));
    },

    async findByUsername(username) {
      return parseRow(await client.user.findUnique({ where: { username: normalizeUsername(username) } }));
    },

    async updateUsername(id, username) {
      try {
        return await read(await client.user.update({ where: { id }, data: { username: normalizeUsername(username) } }));
      } catch (error) {
        // Race-safe authority: the unique index, mapped onto the same error the
        // pre-check raises (never a raw 500).
        if (isUniqueViolation(error)) throw new UsernameTakenError();
        throw error;
      }
    },

    async setAvailableAsReviewer(id, available) {
      return read(await client.user.update({ where: { id }, data: { availableAsReviewer: available } }));
    },
  };
}

/** In-memory store for tests and in-process route tests only. */
export function createMemoryUserProfileStore(initial: readonly UserProfileRecord[] = []): UserProfileStore & {
  readonly records: UserProfileRecord[];
} {
  const records = initial.map((record) => ({ ...record }));
  return {
    records,
    async findById(id) {
      return records.find((record) => record.id === id) ?? null;
    },
    async findByUsername(username) {
      const normalized = normalizeUsername(username);
      return records.find((record) => record.username === normalized) ?? null;
    },
    async updateUsername(id, username) {
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) throw new Error(`No user row with id "${id}".`);
      const normalized = normalizeUsername(username);
      if (records.some((record, i) => i !== index && record.username === normalized)) {
        throw new UsernameTakenError();
      }
      records[index] = { ...records[index], username: normalized };
      return { ...records[index] };
    },
    async setAvailableAsReviewer(id, available) {
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) throw new Error(`No user row with id "${id}".`);
      records[index] = { ...records[index], availableAsReviewer: available };
      return { ...records[index] };
    },
  };
}

let override: UserProfileStore | null | undefined;

/** Test seam: force a store (`null` = "no database"); `undefined` restores discovery. */
export function setUserProfileStoreForTests(store: UserProfileStore | null | undefined): void {
  override = store;
}

async function createPrismaStore(): Promise<UserProfileStore | null> {
  try {
    // Dynamic import inside the try so a missing/un-generated Prisma client
    // fails closed to "no database" instead of crashing module load.
    const { getPrismaClient } = await import("../prisma");
    const client = getPrismaClient() as unknown as PrismaUserProfileClient;
    return createPrismaUserProfileStore(client);
  } catch {
    return null;
  }
}

let discovered: Promise<UserProfileStore | null> | null = null;

/** Returns the profile store, or `null` when no database is configured. Never throws. */
export async function getUserProfileStore(env: NodeJS.ProcessEnv = process.env): Promise<UserProfileStore | null> {
  if (override !== undefined) return override;
  if (!env.DATABASE_URL?.trim()) return null;
  discovered ??= createPrismaStore();
  return discovered;
}

export type UsernameChangeOutcome =
  | { ok: true; username: string }
  | { ok: false; status: 400 | 404 | 409 | 503; code: string; message: string };

/**
 * Applies a requested username change for one user.
 *
 * The caller validates the format (Zod) first; this function owns the rules
 * that need storage: "no change", "already taken" (pre-checked, then the
 * unique index as the race-safe authority) and "user row missing".
 */
export async function changeUsername(
  input: { userId: string; currentUsername: string | null; requested: string },
  store: UserProfileStore,
): Promise<UsernameChangeOutcome> {
  const username = normalizeUsername(input.requested ?? "");
  const current = input.currentUsername ? normalizeUsername(input.currentUsername) : null;

  if (!username) {
    return { ok: false, status: 400, code: "INVALID_INPUT", message: "Enter a username." };
  }
  if (username === current) {
    return {
      ok: false,
      status: 400,
      code: "USERNAME_UNCHANGED",
      message: `Your username is already @${current} — choose a different one to save a change.`,
    };
  }

  // Pre-check for a friendly 409 (a raw P2002 must never surface as a 500).
  const existing = await store.findByUsername(username).catch(() => null);
  if (existing && existing.id !== input.userId) {
    return { ok: false, status: 409, code: "USERNAME_TAKEN", message: "This username is already taken." };
  }

  try {
    const updated = await store.updateUsername(input.userId, username);
    return { ok: true, username: updated.username ?? username };
  } catch (error) {
    if (error instanceof UsernameTakenError) {
      return { ok: false, status: 409, code: "USERNAME_TAKEN", message: error.message };
    }
    if ((error as { code?: unknown } | null)?.code === "P2025") {
      return { ok: false, status: 404, code: "USER_NOT_FOUND", message: "Your account row was not found." };
    }
    throw error;
  }
}
