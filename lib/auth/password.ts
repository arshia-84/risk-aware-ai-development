// Password hashing for Credentials sign-in (Phase 6).
//
// bcrypt via `bcryptjs` (pure JavaScript): no native build step, so it installs
// and runs in the sandbox, the Docker image and serverless bundles alike.
// Cost 12 is the OWASP-recommended floor for bcrypt. bcrypt only considers the
// first 72 bytes of a password, so signup rejects longer passwords instead of
// silently truncating them (see `lib/auth/validation.ts`).

import bcrypt from "bcryptjs";

// Cloudflare Workers/Edge salt generation. bcryptjs tries, in order: the global
// Web Crypto API (`crypto.getRandomValues`), the Node `crypto` module, then a
// registered fallback. On Cloudflare's runtime the global Web Crypto API is
// present, but the module still statically imports Node's `crypto` (see
// bcryptjs' ESM entry), and some Edge bundling/runtime combinations do not put
// `crypto` on the global scope early enough for bcryptjs' feature detection.
// Registering an explicit `globalThis.crypto.getRandomValues` fallback makes
// salt generation deterministic on Edge: it can never throw
// "Neither WebCryptoAPI nor a crypto module is available".
//
// The fallback is only reached when both of bcryptjs' built-in sources fail, so
// it changes nothing in Node/Docker (where `crypto.getRandomValues` also
// exists) and cannot weaken the PRNG: Web Crypto's getRandomValues is
// cryptographically secure.
bcrypt.setRandomFallback((length: number): number[] => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes);
});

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
