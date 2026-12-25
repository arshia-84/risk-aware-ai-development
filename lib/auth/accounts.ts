// Account lifecycle (Phase 6): signup and credential verification.
//
// Pure orchestration over an `AccountRepository`, so the rules (hash on write,
// default role, enumeration-resistant login) are unit-tested without a database.
// Prisma and in-memory repositories live in `lib/auth/userStore.ts`.

import { hashPassword, verifyPassword, dummyPasswordHash } from "./password";
import type { Role } from "./rbac";
import { normalizeEmail, type SignupInput } from "./validation";

/** Role given to every self-service signup. Elevation is an admin-only DB change. */
export const SIGNUP_ROLE: Role = "developer";

export interface AccountRecord {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  passwordHash: string | null;
}

/** Shape that is safe to return to clients (never includes the hash). */
export interface PublicAccount {
  id: string;
  email: string;
  name: string | null;
  role: Role;
}

export interface NewAccount {
  email: string;
  name: string | null;
  passwordHash: string;
  role: Role;
}

export interface AccountRepository {
  findByEmail(email: string): Promise<AccountRecord | null>;
  /** Must throw `EmailTakenError` on a unique-email violation (race-safe). */
  create(account: NewAccount): Promise<AccountRecord>;
}

export class EmailTakenError extends Error {
  readonly code = "EMAIL_TAKEN" as const;

  constructor() {
    super("An account with this email already exists.");
    this.name = "EmailTakenError";
  }
}

export function toPublicAccount(record: AccountRecord): PublicAccount {
  return { id: record.id, email: record.email, name: record.name, role: record.role };
}

export async function createAccount(
  input: SignupInput,
  repository: AccountRepository,
  hash: (password: string) => Promise<string> = hashPassword,
): Promise<PublicAccount> {
  const email = normalizeEmail(input.email);
  if (await repository.findByEmail(email)) throw new EmailTakenError();

  const passwordHash = await hash(input.password);
  const record = await repository.create({
    email,
    name: input.name ?? null,
    passwordHash,
    role: SIGNUP_ROLE,
  });
  return toPublicAccount(record);
}

/**
 * Returns the account when the credentials match, otherwise `null`. Unknown
 * emails, accounts without a password hash and wrong passwords are all the same
 * `null` (and take the same time), so callers cannot enumerate accounts.
 */
export async function authenticate(
  email: string,
  password: string,
  repository: AccountRepository,
  verify: (password: string, hash: string) => Promise<boolean> = verifyPassword,
): Promise<PublicAccount | null> {
  const record = await repository.findByEmail(normalizeEmail(email));
  const storedHash = record?.passwordHash ?? (await dummyPasswordHash());
  const matches = await verify(password, storedHash);
  if (!record || !record.passwordHash || !matches) return null;
  return toPublicAccount(record);
}
