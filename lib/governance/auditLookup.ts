// Authoritative lookup of a task's latest Human Approval Gate decision
// directly from the append-only, hash-chained `AuditLedgerStore`.

import type { AuditLedgerStore } from "../audit/store";
import type { AuditEntry } from "../audit/types";

export interface LatestTaskGateDecision {
  status: "APPROVED" | "REJECTED" | "PENDING";
  entry: AuditEntry | null;
}

/**
 * Returns the latest ledger entry for `taskId` (if any) and its effective gate status.
 * The append-only audit ledger is the single cryptographic source of truth for
 * whether a HIGH-risk task has cleared the Human Approval Gate.
 */
export async function getLatestTaskDecision(
  ledger: AuditLedgerStore,
  taskId: string,
  projectId?: string | null,
): Promise<LatestTaskGateDecision> {
  const entries = projectId ? await ledger.listByProject(projectId) : await ledger.list();
  let latest: AuditEntry | null = null;
  for (const entry of entries) {
    if (entry.taskId !== taskId) continue;
    latest = entry;
  }
  if (!latest && projectId) {
    // Fallback: scan whole ledger in case the task was recorded under a different projectId.
    const all = await ledger.list();
    for (const entry of all) {
      if (entry.taskId === taskId) latest = entry;
    }
  }
  if (!latest) return { status: "PENDING", entry: null };
  return { status: latest.decision, entry: latest };
}
