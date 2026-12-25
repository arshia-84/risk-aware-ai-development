// Safe post-login redirect (Phase 6).
//
// `callbackUrl` comes from the query string, so it is untrusted. Only the path
// (and query) of the target is kept and it is always used as a same-origin
// relative navigation, so an absolute URL or a protocol-relative `//host` value
// can never send the browser off-site.

export const DEFAULT_AFTER_LOGIN = "/dashboard";

const MAX_LENGTH = 2_048;

export function safeCallbackPath(value: string | string[] | undefined | null): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || raw.length > MAX_LENGTH) return DEFAULT_AFTER_LOGIN;
  // Protocol-relative forms (`//host`, `/\host`, `\\host`) are off-site.
  if (/^[\\/]{2}/.test(raw.trim())) return DEFAULT_AFTER_LOGIN;
  try {
    // Parsed against a placeholder origin: relative values resolve to it, and
    // absolute values contribute only their path and query.
    const url = new URL(raw, "http://callback.invalid");
    if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) return DEFAULT_AFTER_LOGIN;
    if (url.pathname === "/login" || url.pathname === "/signup") return DEFAULT_AFTER_LOGIN;
    return `${url.pathname}${url.search}`;
  } catch {
    return DEFAULT_AFTER_LOGIN;
  }
}
