// Password hashing for Credentials sign-in (Phase 6).
//
// bcrypt via `bcryptjs` (pure JavaScript): no native build step, so it installs
// and runs in the sandbox, the Docker image and serverless bundles alike.
// Cost 12 is the OWASP-recommended floor for bcrypt. bcrypt only considers the
// first 72 bytes of a password, so signup rejects longer passwords instead of
// silently truncating them (see `lib/auth/validation.ts`).

import bcrypt from "bcryptjs";

export const BCRYPT_COST = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/** Never throws: a malformed stored hash simply does not verify. */
export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, passwordHash);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | null = null;

/**
 * A real bcrypt hash used when the email is unknown, so "no such user" costs the
 * same CPU time as "wrong password" (no account-enumeration timing signal).
 */
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword("timing-equaliser-not-a-real-password");
  return dummyHash;
}
