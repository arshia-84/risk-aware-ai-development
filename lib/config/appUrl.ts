// Single source of truth for the application's public origin (finalization).
//
// Resolution order:
//   1. NEXT_PUBLIC_APP_URL — the canonical public app URL (also inlined into
//      client bundles, so browser code can build absolute links with it);
//   2. NEXTAUTH_URL — Auth.js's own pin for callback/redirect URLs (keep it
//      set to the same value in production, see .env.example);
//   3. http://localhost:3000 — the local-development default.
//
// Edge-safe: this module is pure (no Node-only imports) because middleware
// (edge runtime) uses it too.

function normalize(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

/** The pinned public origin, or `null` when none of the env vars is set. */
export function getPinnedAppUrl(env: Record<string, string | undefined> = process.env): string | null {
  return normalize(env.NEXT_PUBLIC_APP_URL) ?? normalize(env.NEXTAUTH_URL) ?? normalize(env.AUTH_URL);
}

/**
 * The application's public base URL, without a trailing slash.
 * e.g. `https://app.example.com`.
 */
export function getAppUrl(env: Record<string, string | undefined> = process.env): string {
  return getPinnedAppUrl(env) ?? "http://localhost:3000";
}
