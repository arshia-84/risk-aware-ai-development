// Edge-compatible crypto helpers (Phase: Cloudflare fix).
//
// `lib/crypto/sha256.ts` replaces `node:crypto`'s createHash (unavailable on
// Cloudflare's Edge runtime) and `lib/crypto/randomHex.ts` replaces
// `randomBytes(...).toString("hex")`. The SHA-256 output must be
// byte-identical to node:crypto — existing `ApprovalAuditLog.entryHash`
// values in PostgreSQL verify against it — so it is checked here against
// published FIPS vectors AND node:crypto itself (test code may use Node APIs;
// the library code may not).

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Hex as chainSha256Hex } from "@lib/audit/hashChain";
import { randomHex } from "@lib/crypto/randomHex";
import { sha256Hex } from "@lib/crypto/sha256";

const VECTORS: Array<[string, string]> = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  [
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  ],
  [
    "The quick brown fox jumps over the lazy dog",
    "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
  ],
];

describe("sha256Hex (pure JS, lib/crypto/sha256)", () => {
  it.each(VECTORS)("matches the published test vector for %j", (input, expected) => {
    expect(sha256Hex(input)).toBe(expected);
  });

  it("matches node:crypto across block boundaries, long inputs, and unicode", () => {
    const cases = [
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(65),
      "a".repeat(119),
      "a".repeat(120),
      "a".repeat(128),
      "x".repeat(1000),
      "héllo — ünïcode ✓ 🚀",
      '{"entries":[1,2,3]}',
    ];
    for (const input of cases) {
      expect(sha256Hex(input)).toBe(createHash("sha256").update(input, "utf8").digest("hex"));
    }
  });

  it("the audit hashChain export produces identical digests", () => {
    for (const input of ["payload", "another payload ✓", "a".repeat(200)]) {
      expect(chainSha256Hex(input)).toBe(sha256Hex(input));
    }
  });
});

describe("randomHex (Web Crypto, lib/crypto/randomHex)", () => {
  it("returns exactly 2 lowercase hex chars per byte", () => {
    expect(randomHex()).toMatch(/^[0-9a-f]{8}$/);
    expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
    expect(randomHex(0)).toBe("");
  });

  it("returns distinct values across calls", () => {
    const seen = new Set(Array.from({ length: 100 }, () => randomHex(8)));
    expect(seen.size).toBe(100);
  });
});
