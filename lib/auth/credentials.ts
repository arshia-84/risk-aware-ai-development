// Credentials `authorize` logic (Phase 6), kept free of Next.js/Auth.js imports so
// it is unit-testable. `lib/auth/nextauth.ts` wires it into the Credentials provider.

import { authenticate, type AccountRepository, type PublicAccount } from "./accounts";
import { loginSchema } from "./validation";

export interface AuthorizedUser {
  id: string;
  email: string;
  name?: string;
  /** Phase P2: unique handle (`User.username`), so sessions know who can be addressed in review requests. */
  username?: string | null;
  role: PublicAccount["role"];
}

/**
 * Returns the Auth.js user object for valid credentials, otherwise `null`.
 * Store failures are logged (without credentials) and reported as `null`, so a
 * database outage looks like "invalid credentials" to the browser, never a 500.
 */
export async function authorizeCredentials(
  credentials: unknown,
  repository: AccountRepository | null,
): Promise<AuthorizedUser | null> {
  const parsed = loginSchema.safeParse(credentials);
  if (!parsed.success) return null;
  if (!repository) {
    console.error("[auth] sign-in unavailable: no account database is configured (DATABASE_URL).");
    return null;
  }
  try {
    const account = await authenticate(parsed.data.email, parsed.data.password, repository);
    if (!account) return null;
    return {
      id: account.id,
      email: account.email,
      ...(account.name ? { name: account.name } : {}),
      username: account.username ?? null,
      role: account.role,
    };
  } catch (error) {
    console.error("[auth] sign-in failed while reading the account store:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}
