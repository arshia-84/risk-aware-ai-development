import { describe, expect, it } from "vitest";
import {
  GENESIS_HASH,
  HASH_ALGORITHM,
  canonicalEntryPayload,
  chainEntry,
  computeEntryHash,
  stableStringify,
  verifyChain,
  verifyEntries,
} from "@lib/audit/hashChain";
import type { AuditEntry } from "@lib/audit/types";
import { chainDrafts, makeDraft } from "./helpers";

const HEX_64 = /^[0-9a-f]{64}$/;

describe("canonical serialization", () => {
  it("sorts object keys and preserves array order", () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(stableStringify({ z: { b: true, a: "x" } })).toBe('{"z":{"a":"x","b":true}}');
    expect(stableStringify([3, 1, 2])).toBe("[3,1,2]");
    expect(stableStringify("quote\"and\\slash")).toBe('"quote\\"and\\\\slash"');
  });

  it("produces identical payloads for semantically identical entries", () => {
    const draft = makeDraft();
    const reordered: typeof draft = {
      createdAt: draft.createdAt,
      riskSnapshot: { ...draft.riskSnapshot },
      rationale: draft.rationale,
      selectedMitigations: [...draft.selectedMitigations],
      decision: draft.decision,
      role: draft.role,
      actorEmail: draft.actorEmail,
      actorId: draft.actorId,
      projectId: draft.projectId,
      taskId: draft.taskId,
      id: draft.id,
    };
    expect(canonicalEntryPayload(draft)).toBe(canonicalEntryPayload(reordered));
    expect(computeEntryHash(draft)).toBe(computeEntryHash(reordered));
  });

  it("excludes entryHash from its own payload", () => {
    const entry = chainEntry(null, makeDraft());
    const withDifferentHash = { ...entry, entryHash: "f".repeat(64) };
    expect(computeEntryHash(withDifferentHash)).toBe(entry.entryHash);
  });
});

describe("hash chaining", () => {
  it("starts at a 64-character zero genesis hash", () => {
    expect(GENESIS_HASH).toBe("0".repeat(64));
    expect(GENESIS_HASH).toMatch(HEX_64);
  });

  it("links each entry to its predecessor", () => {
    const [first, second, third] = chainDrafts([makeDraft(), makeDraft(), makeDraft()]);
    expect(first.prevHash).toBe(GENESIS_HASH);
    expect(second.prevHash).toBe(first.entryHash);
    expect(third.prevHash).toBe(second.entryHash);
    expect(first.entryHash).toMatch(HEX_64);
    expect(new Set([first.entryHash, second.entryHash, third.entryHash]).size).toBe(3);
  });

  it("is deterministic for the same draft + predecessor", () => {
    const draft = makeDraft();
    const a = chainEntry(null, draft);
    const b = chainEntry(null, { ...draft });
    expect(a.entryHash).toBe(b.entryHash);
  });

  it("verifies an intact chain", () => {
    const entries = chainDrafts([makeDraft(), makeDraft(), makeDraft()]);
    const result = verifyChain(entries);
    expect(result.valid).toBe(true);
    expect(result.checked).toBe(3);
    expect(result.algorithm).toBe(HASH_ALGORITHM);
    expect(result.headHash).toBe(entries[2].entryHash);
    expect(result.break).toBeUndefined();
  });

  it("treats an empty ledger as valid but empty", () => {
    const result = verifyChain([]);
    expect(result.valid).toBe(true);
    expect(result.checked).toBe(0);
    expect(result.headHash).toBe(GENESIS_HASH);
  });
});

describe("tamper detection", () => {
  it("detects an edited rationale", () => {
    const entries = chainDrafts([makeDraft(), makeDraft(), makeDraft()]);
    const tampered: AuditEntry[] = entries.map((entry, index) => (index === 1 ? { ...entry, rationale: "Approved, no concerns." } : entry));
    const result = verifyChain(tampered);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("hash_mismatch");
    expect(result.break?.index).toBe(1);
    expect(result.break?.entryId).toBe(entries[1].id);
  });

  it("detects an edited decision or role", () => {
    const entries = chainDrafts([makeDraft()]);
    const flipsDecision = verifyChain([{ ...entries[0], decision: "REJECTED" }]);
    expect(flipsDecision.valid).toBe(false);
    expect(flipsDecision.break?.reason).toBe("hash_mismatch");

    const escalatesRole = verifyChain([{ ...entries[0], role: "admin" }]);
    expect(escalatesRole.valid).toBe(false);
    expect(escalatesRole.break?.reason).toBe("hash_mismatch");
  });

  it("detects an edited risk snapshot (e.g. lowered risk score)", () => {
    const [entry] = chainDrafts([makeDraft()]);
    const tampered: AuditEntry = { ...entry, riskSnapshot: { ...entry.riskSnapshot, riskScore: 10 } };
    const result = verifyChain([tampered]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("hash_mismatch");
  });

  it("detects an edited prevHash", () => {
    const [, second] = chainDrafts([makeDraft(), makeDraft()]);
    const result = verifyChain([{ ...second, prevHash: GENESIS_HASH }]);
    // The single entry now claims genesis while its hash covers another prevHash.
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("hash_mismatch");
  });

  it("detects a removed middle entry", () => {
    const [first, , third] = chainDrafts([makeDraft(), makeDraft(), makeDraft()]);
    const result = verifyChain([first, third]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("link_mismatch");
    expect(result.break?.index).toBe(1);
    expect(result.break?.entryId).toBe(third.id);
  });

  it("detects a removed first entry (unexpected genesis)", () => {
    const [, second, third] = chainDrafts([makeDraft(), makeDraft(), makeDraft()]);
    const result = verifyChain([second, third]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("unexpected_genesis");
    expect(result.break?.index).toBe(0);
  });

  it("detects reordered entries", () => {
    const [first, second] = chainDrafts([makeDraft(), makeDraft()]);
    const result = verifyChain([second, first]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("unexpected_genesis");
  });

  it("detects a forged entryHash", () => {
    const [entry] = chainDrafts([makeDraft()]);
    const result = verifyChain([{ ...entry, entryHash: "a".repeat(64) }]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("hash_mismatch");
  });

  it("rejects malformed entries instead of throwing", () => {
    const result = verifyChain([{ id: "x" } as unknown as AuditEntry]);
    expect(result.valid).toBe(false);
    expect(result.break?.reason).toBe("malformed_entry");
  });

  it("verifies a project slice without requiring chain linkage", () => {
    const entries = chainDrafts([makeDraft({ projectId: "a" }), makeDraft({ projectId: "b" }), makeDraft({ projectId: "a" })]);
    const slice = entries.filter((entry) => entry.projectId === "a");
    // A slice is not contiguous in the global chain, so only self-integrity holds.
    expect(verifyChain(slice).valid).toBe(false);
    const selfIntegrity = verifyEntries(slice);
    expect(selfIntegrity.valid).toBe(true);
    expect(selfIntegrity.checked).toBe(2);
  });
});
