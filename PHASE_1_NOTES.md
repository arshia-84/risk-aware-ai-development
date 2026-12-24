# Phase 1 Notes — Risk Engine

**Branch:** `arena/phase-1-risk-engine` (stacked on `arena/phase-0-scaffold`, PR #1)
**Goal:** The core intelligence pipeline: raw prompt → structured task decomposition → scored, policy-gated components → project-level risk.

---

## 1. What was implemented

### `lib/risk/types.ts`
Pure types: `RiskDimensions` (5 keys), `DecomposedComponent`, `AnalyzedComponent`, `PipelineStage`, `AnalysisResult`.

### `lib/risk/scoring.ts`
- `DIMENSION_WEIGHTS` — 5 weighted dimensions (auth/authz 0.30, data 0.22, financial 0.22, infra 0.16, external API 0.10). Weights are a documented Phase 1 choice (spec 02 fixes the dimensions, not the numbers).
- `computeComponentScore(dimensions)` — weighted composite, clamped 0–100.
- Tier thresholds — LOW 0–39, MEDIUM 40–74, HIGH 75–100 (documented choice).
- `computeOverallRiskScore(components)` — score-weighted mean (high-risk components dominate the aggregate; equal-weight fallback when all scores are 0).
- `overallTier(components)` — **worst component tier wins** (any HIGH pins the project HIGH).

### `lib/risk/policyEngine.ts`
Deterministic keyword overrides, **never trusting the LLM score**:
- HIGH-risk patterns (spec 02: `auth`, `oauth`, `jwt`, `session`, `stripe`, `billing`, `payment`, `rbac`, `encryption`) → pinned **HIGH** with min score **80** regardless of computed score.
- MEDIUM patterns (spec 02: `sql`, `migration`, `permissions`, `rate-limit`, `validation`, `webhook`) → forced ≥ MEDIUM.
- Pure functions; never lowers a tier; returns the matched patterns + a human-readable override reason.

### `lib/risk/llm.ts`
- `decomposePrompt(prompt, { forceFallback })` — two paths, same Zod-validated shape:
  - **LLM** (when `OPENAI_API_KEY` is set): OpenAI chat completions with structured JSON output, validated with Zod. Any failure (network, schema, bad JSON) falls back deterministically.
  - **Fallback** (default/offline): deterministic keyword heuristics (10 templates) → 1–12 atomic components. Stable ids via FNV-1a hash of (prompt + title).
- The LLM only decomposes + fills dimensions — scores, tiers, and policy overrides are always computed deterministically.

### `lib/risk/pipeline.ts`
`runAnalysis(prompt, { forceFallback, onStage })` — orchestrates: parse → decompose → score → policy → aggregate. Emits `PipelineStage` events (`parse`, `decompose`, `score`, `policy`, `aggregate`) for the SSE layer. Returns a validated `AnalysisResult`.

### `lib/risk/schema.ts`
Zod request/response contracts (`analyzeRequestSchema`, `analyzeResponseSchema`), component/dimension schemas. The response is re-validated in the API route itself.

### `src/app/api/projects/analyze/route.ts`
`POST /api/projects/analyze` — Zod-validated request (`{ "prompt": string, "projectId"?: string }`), calls the pipeline, returns `NextResponse.json(validatedResult)`. `GET` returns 405. Errors → 400 (validation) / 500 (pipeline).

### `src/app/api/projects/analyze/stream/route.ts`
`POST /api/projects/analyze/stream` — minimal SSE variant. Streams `stage` events (parse → decompose → score → policy → aggregate), then a `result` event and `done`. Errors stream as `error` events. `Content-Type: text/event-stream`.

### Tests (`tests/risk/*.test.ts`)
46 unit tests via **Vitest**:
- `policyEngine.test.ts` — **payment/auth/RBAC can never be downgraded from HIGH** (11 keyword cases + extreme LLM scores 5 and 95 + free-text matching + MEDIUM floor + no-keyword LOW).
- `scoring.test.ts` — weights sum to 1, weighted composite math, thresholds, overall aggregation, overall tier = max.
- `pipeline.test.ts` — deterministic fallback pipeline, stage events, determinism (stable ids), 8-char floor, HIGH floor end-to-end.
- `analyzeRoute.test.ts` — HTTP contract: 200 valid, 400 short prompt, 400 invalid JSON, 400 missing prompt.

---

## 2. What was intentionally left out / not done

- **No DB writes** — the API is stateless by design. Wiring `Project` / `TaskComponent` persistence is Phase 3 (sandbox runner + BullMQ worker).
- **No demo rewiring** — the simulated prototype at `/demo` is unchanged (spec says don't rewrite it from scratch). Wiring the real engine into the dashboard dashboard is a follow-up.
- **No LLM behavior verified here** — no `OPENAI_API_KEY` is available in this sandbox, so the LLM path is implemented but **unverified**. The fallback path is fully tested. To verify the LLM path, set `OPENAI_API_KEY` and re-run `POST /api/projects/analyze` — the response `source` field will report `"llm"`.
- **No real decomposition from the LLM** — the fallback is a *heuristic mock*, not an actual decomposition of arbitrary prompts. That is expected for Phase 1; the two paths share a single Zod contract.
- **No auth on the API** — the endpoint is open by design (local dev, Phase 1). RBAC + signed approvals arrive in Phase 4.
- **No migration** — Prisma schema is unchanged; no migration committed yet.

---

## 3. Known issues

- `prisma validate` / `prisma generate` still blocked in this sandbox (no engine download) — unchanged from Phase 0.
- Vitest prints a "CJS build of Vite's Node API is deprecated" notice — cosmetic, from vitest 2.x; harmless.
- The SSE endpoint is minimal (one `ReadableStream` per request, no real batching/waiting). It streams the *current* pipeline; it does not yet fan out async BullMQ work — that's Phase 3.
- The LLM path uses `fetch` directly (no `@openai/sdk` dependency). Add `@openai/sdk` when the LLM path is verified in a key-carrying environment.
- Next.js `next lint` is deprecated (roadmap) — the standard Phase 0 notice still applies.
- Demo remains a simulation — do **not** take its hardcoded component scores as production risk data.

---

## 4. Verification results (this sandbox)

| Step | Result |
| --- | --- |
| `npm install` (+ vitest) | ✅ |
| `npm test` | ✅ **46/46 tests pass** (4 files) |
| `tsc --noEmit` (typecheck) | ✅ clean |
| `next lint` | ✅ no warnings/errors |
| `next build` | ✅ compiled; 2 dynamic API routes registered |
| HTTP smoke test | ✅ `POST /api/projects/analyze` → 200 validated JSON; 400 on short/invalid prompts; SSE stream emits `stage` + `result` + `done` events |
| `prisma validate` / `generate` | ❌ network-blocked (unchanged, Phase 0) |

---

## 5. Exact next task — Phase 2

**Tiered autonomy pipeline (spec 03 + spec 02's remaining scope):**

1. Persist analyzed components to the DB (`Project` + `TaskComponent`) — add `prisma/migrations/` and wire the API to create them.
2. Build the BullMQ worker (`src/workers/`) that consumes `TaskComponent` rows and runs LOW-risk automation (codegen → tests → PR via GitHub API).
3. SSE for the run pipeline: stream code-generation / test / PR stages to the dashboard (from spec 05).
4. Replace the demo's simulated components with the real engine output + an SSE tail (kept behind `/demo`).
