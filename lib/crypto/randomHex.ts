// Edge-compatible random hex via the Web Crypto API (`crypto.getRandomValues`),
// a drop-in replacement for `node:crypto`'s `randomBytes(n).toString("hex")`:
// available in Node >= 19, browsers, and Cloudflare Workers/Pages alike.

/** `byteCount` cryptographically random bytes as lowercase hex (2 chars/byte). */
export function randomHex(byteCount = 4): string {
  const bytes = new Uint8Array(byteCount);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}
