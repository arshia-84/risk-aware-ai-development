// Tamper-evident hash chain for `ApprovalAuditLog` (spec 04).
//
// Each entry stores `prevHash` (the hash of the previous entry in the ledger)
// and `entryHash` = sha256 over a canonical serialization of the entry itself,
// including `prevHash`. Consequences:
//
//   * editing any field of an entry breaks that entry's hash;
//   * deleting a middle entry breaks the link held by its successor;
//   * reordering entries breaks the link chain;
//   * editing `prevHash`/`entryHash` directly breaks the recomputation.
//
// Verification is deterministic and offline: it only needs the entries.

import { sha256Hex as sha256HexPureJs } from "../crypto/sha256";
import type { AuditEntry, AuditEntryDraft } from "./types";

export const HASH_ALGORITHM = "sha256" as const;

/** `prevHash` of the first entry in the ledger. */
export const GENESIS_HASH = "0".repeat(64);

/**
 * Deterministic JSON serialization: object keys are sorted recursively and
 * arrays keep their order. Guarantees the same bytes for the same entry on
 * every runtime (unlike `JSON.stringify` over a freshly built object literal,
 * where key order depends on construction sites).
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  throw new TypeError(`Cannot canonicalize value of type ${typeof value}`);
}

/**
 * The exact payload covered by `entryHash`: every immutable field of the entry,
 * including `prevHash`, excluding only `entryHash` itself.
 */
export function canonicalEntryPayload(entry: AuditEntryDraft | AuditEntry): string {
  // Spread (rather than an explicit field list) so any field added to the entry
  // type in the future is automatically covered by the hash.
  const payload: Record<string, unknown> = { ...entry };
  delete payload.entryHash;
  payload.selectedMitigations = [...entry.selectedMitigations];
  return stableStringify(payload);
}

/**
 * SHA-256 hex digest via the pure-JS implementation in `lib/crypto/sha256.ts`
 * (identical output to `node:crypto`, but runnable on Cloudflare's Edge
 * runtime where `node:crypto` is unavailable without `nodejs_compat`).
 */
export function sha256Hex(payload: string): string {
  return sha256HexPureJs(payload);
}

export function computeEntryHash(entry: AuditEntryDraft | AuditEntry): string {
  return sha256Hex(canonicalEntryPayload(entry));
}

/** Appends the chain fields to a draft, linking it to `previous`. */
export function chainEntry(previous: AuditEntry | null | undefined, draft: AuditEntryDraft): AuditEntry {
  const prevHash = previous ? previous.entryHash : GENESIS_HASH;
  const withPrev: AuditEntry = { ...draft, prevHash, entryHash: "" };
  return { ...withPrev, entryHash: computeEntryHash(withPrev) };
}

export type ChainBreakReason =
  | "unexpected_genesis"
  | "link_mismatch"
  | "hash_mismatch"
  | "malformed_entry";

export interface ChainBreak {
  /** Zero-based position in the verified array. */
  index: number;
  entryId: string | null;
  reason: ChainBreakReason;
  detail: string;
}

export interface ChainVerification {
  valid: boolean;
  algorithm: typeof HASH_ALGORITHM;
  genesisHash: string;
  checked: number;
  headHash: string;
  break?: ChainBreak;
}

function looksLikeEntry(value: unknown): value is AuditEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    typeof entry.entryHash === "string" &&
    typeof entry.prevHash === "string" &&
    Array.isArray(entry.selectedMitigations) &&
    typeof entry.riskSnapshot === "object" &&
    entry.riskSnapshot !== null
  );
}

/** Re-hashes each entry without checking links (integrity of a project slice). */
export function verifyEntries(entries: readonly AuditEntry[]): ChainVerification {
  let headHash = GENESIS_HASH;
  for (const [index, entry] of entries.entries()) {
    if (!looksLikeEntry(entry)) {
      return {
        valid: false,
        algorithm: HASH_ALGORITHM,
        genesisHash: GENESIS_HASH,
        checked: index,
        headHash,
        break: { index, entryId: null, reason: "malformed_entry", detail: "Entry is missing required audit fields." },
      };
    }
    if (computeEntryHash(entry) !== entry.entryHash) {
      return {
        valid: false,
        algorithm: HASH_ALGORITHM,
        genesisHash: GENESIS_HASH,
        checked: index,
        headHash,
        break: {
          index,
          entryId: entry.id,
          reason: "hash_mismatch",
          detail: "entryHash does not match the entry contents (the record was modified).",
        },
      };
    }
    headHash = entry.entryHash;
  }
  return {
    valid: true,
    algorithm: HASH_ALGORITHM,
    genesisHash: GENESIS_HASH,
    checked: entries.length,
    headHash,
  };
}

/** Full chain verification: link continuity first, then per-entry hashes. */
export function verifyChain(entries: readonly AuditEntry[]): ChainVerification {
  let headHash = GENESIS_HASH;
  for (const [index, entry] of entries.entries()) {
    if (!looksLikeEntry(entry)) {
      return {
        valid: false,
        algorithm: HASH_ALGORITHM,
        genesisHash: GENESIS_HASH,
        checked: index,
        headHash,
        break: { index, entryId: null, reason: "malformed_entry", detail: "Entry is missing required audit fields." },
      };
    }

    if (index === 0) {
      if (entry.prevHash !== GENESIS_HASH) {
        return {
          valid: false,
          algorithm: HASH_ALGORITHM,
          genesisHash: GENESIS_HASH,
          checked: 0,
          headHash,
          break: {
            index,
            entryId: entry.id,
            reason: "unexpected_genesis",
            detail: "First entry does not point at the genesis hash (an earlier entry may have been removed).",
          },
        };
      }
    } else if (entry.prevHash !== headHash) {
      return {
        valid: false,
        algorithm: HASH_ALGORITHM,
        genesisHash: GENESIS_HASH,
        checked: index,
        headHash,
        break: {
          index,
          entryId: entry.id,
          reason: "link_mismatch",
          detail: "prevHash does not match the previous entry's entryHash (entry removed or reordered).",
        },
      };
    }

    const recomputed = computeEntryHash(entry);
    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        algorithm: HASH_ALGORITHM,
        genesisHash: GENESIS_HASH,
        checked: index,
        headHash,
        break: {
          index,
          entryId: entry.id,
          reason: "hash_mismatch",
          detail: "entryHash does not match the entry contents (the record was modified).",
        },
      };
    }

    headHash = entry.entryHash;
  }

  return {
    valid: true,
    algorithm: HASH_ALGORITHM,
    genesisHash: GENESIS_HASH,
    checked: entries.length,
    headHash,
  };
}
