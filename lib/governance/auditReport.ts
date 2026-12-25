// Compliance report shaping for `GET /api/projects/[id]/audit` (spec 04).
//
// The project slice is verified two ways:
//   * self-integrity — every entry's `entryHash` is recomputed;
//   * whole-ledger chain — `prevHash`/`entryHash` linkage across all entries, so
//     an entry deleted from another project still breaks the reported chain.

import { HASH_ALGORITHM, GENESIS_HASH, verifyChain, verifyEntries, type ChainVerification } from "../audit/hashChain";
import type { AuditEntry, AuditStoreInfo } from "../audit/types";

export interface AuditReportChain {
  algorithm: typeof HASH_ALGORITHM;
  genesisHash: string;
  verified: boolean;
  checked: number;
  headHash: string;
  scope: "project-slice";
  globalChain: {
    verified: boolean;
    checked: number;
    headHash: string;
    break?: ChainVerification["break"];
  };
  break?: ChainVerification["break"];
}

export interface AuditReport {
  projectId: string;
  generatedAt: string;
  store: AuditStoreInfo;
  chain: AuditReportChain;
  entries: AuditEntry[];
}

export function buildAuditReport(input: {
  projectId: string;
  entries: readonly AuditEntry[];
  allEntries: readonly AuditEntry[];
  store: AuditStoreInfo;
  generatedAt?: string;
}): AuditReport {
  const slice = verifyEntries(input.entries);
  const global = verifyChain(input.allEntries);
  const verified = slice.valid && global.valid;

  const chain: AuditReportChain = {
    algorithm: HASH_ALGORITHM,
    genesisHash: GENESIS_HASH,
    verified,
    checked: input.entries.length,
    headHash: slice.headHash,
    scope: "project-slice",
    globalChain: {
      verified: global.valid,
      checked: global.checked,
      headHash: global.headHash,
      ...(global.break ? { break: global.break } : {}),
    },
    ...(slice.break ?? global.break ? { break: slice.break ?? global.break } : {}),
  };

  return {
    projectId: input.projectId,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    store: input.store,
    chain,
    entries: input.entries.map((entry) => ({
      ...entry,
      selectedMitigations: [...entry.selectedMitigations],
      riskSnapshot: { ...entry.riskSnapshot, recommendedMitigations: [...entry.riskSnapshot.recommendedMitigations] },
    })),
  };
}

const CSV_COLUMNS = [
  "entryId",
  "createdAt",
  "projectId",
  "taskId",
  "taskTitle",
  "riskLevel",
  "riskScore",
  "decision",
  "role",
  "actorId",
  "actorUserId",
  "actorEmail",
  "rationale",
  "selectedMitigations",
  "prevHash",
  "entryHash",
] as const;

function escapeCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180-style CSV export of the audit entries, one row per decision. */
export function auditReportToCsv(entries: readonly AuditEntry[]): string {
  const rows: string[] = [CSV_COLUMNS.join(",")];
  for (const entry of entries) {
    const cells: Record<(typeof CSV_COLUMNS)[number], unknown> = {
      entryId: entry.id,
      createdAt: entry.createdAt,
      projectId: entry.projectId ?? "",
      taskId: entry.taskId,
      taskTitle: entry.riskSnapshot.taskTitle,
      riskLevel: entry.riskSnapshot.riskLevel,
      riskScore: entry.riskSnapshot.riskScore,
      decision: entry.decision,
      role: entry.role,
      actorId: entry.actorId,
      actorUserId: entry.actorUserId ?? entry.actorId,
      actorEmail: entry.actorEmail,
      rationale: entry.rationale,
      selectedMitigations: entry.selectedMitigations.join(" | "),
      prevHash: entry.prevHash,
      entryHash: entry.entryHash,
    };
    rows.push(CSV_COLUMNS.map((column) => escapeCell(cells[column])).join(","));
  }
  return `${rows.join("\r\n")}\r\n`;
}
