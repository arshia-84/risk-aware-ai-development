import type { GeneratedCode } from "../ai/codeGenerator";
import type { RiskLevel } from "../risk/types";
import type { VerificationReport } from "../sandbox/types";

export type RiskTier = RiskLevel;

export type AutonomyState =
  | "PENDING"
  | "RUNNING"
  | "BLOCKED_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "PEER_REVIEW"
  | "VERIFICATION_PENDING"
  | "COMPLETED"
  | "FAILED";

export type AutonomyAction =
  | "GENERATE_AND_VERIFY"
  | "GENERATE_FOR_PEER_REVIEW"
  | "HUMAN_APPROVAL_GATE"
  | "HALT";

export interface AutonomyRoute {
  action: AutonomyAction;
  generate: boolean;
  verify: boolean;
  requirePeerReview: boolean;
  enqueueHumanApproval: boolean;
  state: AutonomyState;
}

export type PipelineEventType =
  | "STARTED"
  | "HIGH_RISK_INTERCEPTED"
  | "GENERATING"
  | "GENERATED"
  | "VERIFICATION_STARTED"
  | "VERIFICATION_COMPLETED"
  | "PEER_REVIEW_REQUIRED"
  | "COMPLETED"
  | "FAILED";

export interface PipelineEvent {
  type: PipelineEventType;
  message: string;
  at: string;
}

export interface DevelopmentResult {
  taskId: string;
  projectId?: string;
  riskTier: RiskTier;
  state: AutonomyState;
  action: AutonomyAction;
  events: PipelineEvent[];
  generatedCode?: GeneratedCode;
  diff?: string;
  verification?: VerificationReport;
  gateJobId?: string;
  error?: string;
}

export interface TaskStateRecord {
  taskId: string;
  state: AutonomyState;
  updatedAt: string;
  result?: DevelopmentResult;
  /** Only a trusted approval service should set this; job payloads cannot. */
  approvedGuardrails?: string[];
}
