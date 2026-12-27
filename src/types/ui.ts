// Shared client-side UI domain types (Phase P3: demo-only task types removed;
// the dashboard reads persisted projects directly).

import type { AuditEntry } from "@lib/audit/types";
import type { Role } from "@lib/auth/rbac";
import type { PipelineStage } from "@lib/risk/types";

export type ActorRole = Role; // "developer" | "security_reviewer" | "admin"
export interface AuditChainBreak {
  index: number;
  entryId: string | null;
  reason: string;
  detail: string;
}

export interface AuditReportClient {
  ok?: boolean;
  projectId: string;
  generatedAt: string;
  store: {
    kind: "prisma" | "file" | "memory" | string;
    description?: string;
    note?: string;
    durable: boolean;
  };
  chain: {
    algorithm?: "sha256" | string;
    genesisHash?: string;
    verified: boolean;
    checked: number;
    headHash: string | null;
    scope?: "project-slice" | string;
    globalChain: {
      verified: boolean;
      checked: number;
      headHash: string | null;
      break?: AuditChainBreak;
    };
    break?: AuditChainBreak;
  };
  entries: AuditEntry[];
  exportedBy?: {
    email: string;
    role: Role;
  };
}

export interface DecisionResponseClient {
  ok: boolean;
  decision: "APPROVED" | "REJECTED";
  entry: AuditEntry;
  chain: {
    verified: boolean;
    algorithm: "sha256";
    genesisHash: string;
    checked: number;
    headHash: string;
    break?: AuditChainBreak;
  };
  store: {
    mode: string;
    ledger: {
      kind: string;
      description: string;
      durable: boolean;
    };
    taskSource: string;
    note: string;
  };
  sideEffects: {
    enqueue: { attempted: boolean; queued: boolean; jobId?: string; reason?: string };
    state: { attempted: boolean; updated: boolean; reason?: string };
    warnings: string[];
  } | null;
}

export type { PipelineStage };
