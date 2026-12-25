// Shared types for the Risk Engine (Phase 1).
// Pure data — no runtime logic lives here.

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export interface RiskDimensions {
  /** How sensitive the data involved is (0–100). */
  dataSensitivity: number;
  /** Impact of authentication / authorization weakening (0–100). */
  authAuthzImpact: number;
  /** Exposure to billing / money movement (0–100). */
  financialBillingExposure: number;
  /** Infra / schema mutation footprint (0–100). */
  infraSchemaMutation: number;
  /** Blast radius of external API calls (0–100). */
  externalApiBlastRadius: number;
}

/** Weighted composite risk score components (0–100 each). */
export interface DecomposedComponent {
  id: string;
  title: string;
  domain: string;
  affectedLayers: string[];
  riskDimensions: RiskDimensions;
  whyRisky: string;
  whatCouldGoWrong: string;
  recommendedAction: string;
  /** LLM-authored description of the component (feeds the handoff prompt). */
  description?: string;
  /** LLM-authored acceptance criteria (feeds the handoff prompt). */
  acceptanceCriteria?: string[];
}

export type ComponentCategory =
  | "UI"
  | "CRUD"
  | "SECURITY"
  | "DATA"
  | "PAYMENTS"
  | "API"
  | "INFRASTRUCTURE"
  | "QUALITY"
  | "GENERAL";

/** A fully scored + policy-adjusted component, ready for the API response. */
export interface AnalyzedComponent extends DecomposedComponent {
  riskScore: number;
  riskLevel: RiskLevel;
  status: "PENDING";
  /** Non-null when a deterministic policy rule pinned this component (e.g. HIGH). */
  policyOverride: string | null;
  /** Phase 4 governance metadata (populated by the analyze API route). */
  category?: ComponentCategory;
  blastRadius?: string;
  blastRadiusScore?: number;
  potentialConsequences?: string[];
  recommendedMitigations?: string[];
}

export interface PipelineStage {
  name: "parse" | "decompose" | "score" | "policy" | "aggregate";
  status: "started" | "completed" | "failed";
  message: string;
}

export interface AnalysisResult {
  requestId: string;
  prompt: string;
  projectId?: string;
  persisted?: "database" | "local-registry" | "none";
  /** "llm" in dev/prod; "mock" only under the test-only ALLOW_MOCK_AI gate. */
  source: "llm" | "mock";
  components: AnalyzedComponent[];
  overallRiskScore: number;
  riskTier: RiskLevel;
  highRiskCount: number;
  stages: PipelineStage[];
}
