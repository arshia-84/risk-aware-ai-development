// Shared in-process cache for recent task execution artifacts so the VCS
// pull-request route can attach generated files and verification status without
// re-running generation when a task was just executed.

import type { GeneratedCode } from "../ai/codeGenerator";
import type { AutonomyState, PipelineEvent } from "./types";
import type { ComponentCategory, RiskDimensions, RiskLevel } from "../risk/types";
import type { VerificationReport } from "../sandbox/types";

export interface CachedTaskExecution {
  ok: boolean;
  blocked: boolean;
  code?: "HUMAN_APPROVAL_REQUIRED" | "TASK_REJECTED" | "EXECUTION_FAILED";
  taskId: string;
  projectId: string;
  title: string;
  domain?: string;
  category?: ComponentCategory;
  riskLevel: RiskLevel;
  riskScore: number;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  blastRadius?: string;
  blastRadiusScore?: number;
  affectedLayers?: string[];
  riskDimensions?: RiskDimensions;
  recommendedAction?: string;
  recommendedMitigations: string[];
  policyOverride?: string | null;
  approvalStatus: "APPROVED" | "REJECTED" | "PENDING" | "NOT_REQUIRED";
  action: string;
  state: AutonomyState;
  message: string;
  events: PipelineEvent[];
  generatedCode?: GeneratedCode;
  diff?: string;
  verification?: VerificationReport;
  approvalEntryId?: string;
  approvalEntryHash?: string;
}

const GLOBAL_ARTIFACTS_KEY = "__raad_task_artifacts__";
type ArtifactGlobal = typeof globalThis & {
  [GLOBAL_ARTIFACTS_KEY]?: Map<string, CachedTaskExecution>;
};

function getArtifactMap(): Map<string, CachedTaskExecution> {
  const g = globalThis as ArtifactGlobal;
  if (!g[GLOBAL_ARTIFACTS_KEY]) {
    g[GLOBAL_ARTIFACTS_KEY] = new Map<string, CachedTaskExecution>();
  }
  return g[GLOBAL_ARTIFACTS_KEY];
}

export function getCachedTaskExecution(taskId: string): CachedTaskExecution | null {
  return getArtifactMap().get(taskId) ?? null;
}

export function cacheTaskExecution(result: CachedTaskExecution): void {
  getArtifactMap().set(result.taskId, result);
}

export function clearCachedTaskExecutions(): void {
  getArtifactMap().clear();
}
