// Shared client-side UI domain types for Phase 4 Frontend & VCS.

import type { GeneratedCode } from "@lib/ai/codeGenerator";
import type { AuditEntry } from "@lib/audit/types";
import type { Role } from "@lib/auth/rbac";
import type { AutonomyState, PipelineEvent } from "@lib/autonomy/types";
import type { PipelineStage, RiskDimensions, RiskLevel } from "@lib/risk/types";
import type { CreatedPullRequest, PrPolicyDecision, VcsConfigStatus, VcsStatus } from "@lib/vcs/github";

export type ActorRole = Role; // "developer" | "security_reviewer" | "admin"
export type RiskFilter = "ALL" | RiskLevel;

export type UiTaskStatus =
  | "PENDING"
  | "BLOCKED_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "RUNNING"
  | "PEER_REVIEW"
  | "VERIFICATION_PENDING"
  | "COMPLETED"
  | "FAILED";

export interface TaskPrState {
  status: VcsStatus | "idle";
  message: string;
  policy?: PrPolicyDecision;
  pr: CreatedPullRequest | null;
  warnings: string[];
  githubConfigured: boolean;
  updatedAt?: string;
}

export interface DashboardTask {
  id: string;
  projectId: string;
  title: string;
  domain: string;
  category: string;
  affectedLayers: string[];
  riskDimensions: RiskDimensions;
  riskLevel: RiskLevel;
  riskScore: number;
  policyOverride: string | null;
  whyRisky: string;
  whatCouldGoWrong: string;
  blastRadius: string;
  blastRadiusScore: number;
  potentialConsequences: string[];
  recommendedAction: string;
  recommendedMitigations: string[];
  status: UiTaskStatus;
  progress: number;
  approvedByHuman: boolean;
  generatedCode: GeneratedCode | null;
  diff: string | null;
  verificationSummary: string[];
  pipelineEvents: PipelineEvent[];
  approvalEntryId?: string;
  approvalEntryHash?: string;
  prState: TaskPrState;
}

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

export type { AutonomyState, CreatedPullRequest, PipelineStage, VcsConfigStatus };
