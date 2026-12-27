// Zod schemas for the Risk Engine — request/response validation contracts.
import { z } from "zod";

export const riskDimensionsSchema = z.object({
  dataSensitivity: z.number().min(0).max(100),
  authAuthzImpact: z.number().min(0).max(100),
  financialBillingExposure: z.number().min(0).max(100),
  infraSchemaMutation: z.number().min(0).max(100),
  externalApiBlastRadius: z.number().min(0).max(100),
});

/** Raw decomposed component (pre-scoring) — what the LLM produces. */
export const decomposedComponentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  domain: z.string().min(1).max(80),
  affectedLayers: z.array(z.string().min(1)).max(12),
  riskDimensions: riskDimensionsSchema,
  whyRisky: z.string().min(1).max(2000),
  whatCouldGoWrong: z.string().min(1).max(2000),
  recommendedAction: z.string().min(1).max(2000),
  description: z.string().min(1).max(4000).optional(),
  acceptanceCriteria: z.array(z.string().min(1).max(500)).max(12).optional(),
});

export const riskLevelSchema = z.enum(["LOW", "MEDIUM", "HIGH"]);

export const componentCategorySchema = z.enum([
  "UI",
  "CRUD",
  "SECURITY",
  "DATA",
  "PAYMENTS",
  "API",
  "INFRASTRUCTURE",
  "QUALITY",
  "GENERAL",
]);

/** A scored + policy-adjusted component as returned by the API. */
export const analyzedComponentSchema = decomposedComponentSchema.extend({
  riskScore: z.number().min(0).max(100),
  riskLevel: riskLevelSchema,
  status: z.literal("PENDING"),
  policyOverride: z.string().nullable(),
  category: componentCategorySchema.optional(),
  blastRadius: z.string().optional(),
  blastRadiusScore: z.number().min(0).max(100).optional(),
  potentialConsequences: z.array(z.string().min(1)).optional(),
  recommendedMitigations: z.array(z.string().min(1)).optional(),
});

export const pipelineStageSchema = z.object({
  name: z.enum(["parse", "decompose", "score", "policy", "aggregate"]),
  status: z.enum(["started", "completed", "failed"]),
  message: z.string(),
});

export const analyzeRequestSchema = z.object({
  prompt: z.string().min(8).max(20_000).trim(),
  projectId: z.string().min(1).max(100).optional(),
  projectName: z.string().min(1).max(200).optional(),
  stream: z.boolean().optional(),
  /**
   * Phase P1: explicit re-analysis of an already ANALYZED project. Honoured
   * ONLY for an admin actor; anyone else still gets 409 ALREADY_ANALYZED.
   */
  force: z.boolean().optional(),
});

export const analyzeResponseSchema = z.object({
  requestId: z.string(),
  prompt: z.string(),
  projectId: z.string().optional(),
  persisted: z.enum(["database", "local-registry", "none"]).optional(),
  source: z.enum(["llm", "mock"]),
  components: z.array(analyzedComponentSchema).min(1).max(12),
  overallRiskScore: z.number().min(0).max(100),
  riskTier: riskLevelSchema,
  highRiskCount: z.number().int().nonnegative(),
  stages: z.array(pipelineStageSchema),
});

export type AnalyzeRequest = z.infer<typeof analyzeRequestSchema>;
export type AnalyzeResponse = z.infer<typeof analyzeResponseSchema>;
export type AnalyzedComponentInput = z.infer<typeof analyzedComponentSchema>;
export type RiskDimensionsInput = z.infer<typeof riskDimensionsSchema>;
