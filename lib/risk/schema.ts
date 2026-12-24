// Zod schemas for the Risk Engine — request/response validation contracts.
import { z } from "zod";

export const riskDimensionsSchema = z.object({
  dataSensitivity: z.number().min(0).max(100),
  authAuthzImpact: z.number().min(0).max(100),
  financialBillingExposure: z.number().min(0).max(100),
  infraSchemaMutation: z.number().min(0).max(100),
  externalApiBlastRadius: z.number().min(0).max(100),
});

/** Raw decomposed component (pre-scoring) — what the LLM/fallback produces. */
export const decomposedComponentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  domain: z.string().min(1).max(80),
  affectedLayers: z.array(z.string().min(1)).max(12),
  riskDimensions: riskDimensionsSchema,
  whyRisky: z.string().min(1).max(2000),
  whatCouldGoWrong: z.string().min(1).max(2000),
  recommendedAction: z.string().min(1).max(2000),
});

export const riskLevelSchema = z.enum(["LOW", "MEDIUM", "HIGH"]);

/** A scored + policy-adjusted component as returned by the API. */
export const analyzedComponentSchema = decomposedComponentSchema.extend({
  riskScore: z.number().min(0).max(100),
  riskLevel: riskLevelSchema,
  status: z.literal("PENDING"),
  policyOverride: z.string().nullable(),
});

export const pipelineStageSchema = z.object({
  name: z.enum(["parse", "decompose", "score", "policy", "aggregate"]),
  status: z.enum(["started", "completed", "failed"]),
  message: z.string(),
});

export const analyzeRequestSchema = z.object({
  prompt: z.string().min(8).max(20_000).trim(),
  projectId: z.string().min(1).max(100).optional(),
});

export const analyzeResponseSchema = z.object({
  requestId: z.string(),
  prompt: z.string(),
  source: z.enum(["llm", "fallback"]),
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
