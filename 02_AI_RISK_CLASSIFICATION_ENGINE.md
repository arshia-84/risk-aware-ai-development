# Task 02: AI Requirement Decomposition & Risk Scoring Engine

## Objective
Build the core intelligence pipeline that turns a raw software prompt into a structured task graph with deterministic + LLM risk scoring.

## Tasks
- [ ] Design strict Zod / JSON Schema for decomposed tasks (`title`, `domain`, `affectedLayers`, `riskDimensions`, `whyRisky`, `whatCouldGoWrong`, `recommendedAction`).
- [ ] Build `POST /api/projects/analyze` endpoint:
  - Calls LLM with structured output to decompose requirements into 5–12 atomic components.
  - Runs deterministic policy rules (`lib/risk/policyEngine.ts`) to prevent LLM under-classification:
    - Keywords/patterns matching `auth`, `oauth`, `jwt`, `session`, `stripe`, `billing`, `payment`, `rbac`, `encryption` force `riskTier = HIGH` and `minScore = 80`.
    - Patterns matching `sql`, `migration`, `permissions`, `rate-limit`, `validation`, `webhook` force at least `MEDIUM`.
- [ ] Compute weighted `overallRiskScore` (0–100) across all project components.
- [ ] Stream real-time analysis stages to the frontend via Server-Sent Events (SSE).
