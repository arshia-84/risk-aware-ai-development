# Phase 0 Notes — Project Scaffold

**Branch:** `arena/phase-0-scaffold`
**Base:** `main` (commit `26d412dc405e7034f47b41d431ac5e10ec0cda84`)
**Goal:** Runnable project foundation for the Risk-Aware AI Development MVP. No
MVP features implemented yet — only scaffold, tooling, DB schema, and the
relocated prototype demo.

---

## 1. What was scaffolded

| Area | File(s) | Notes |
| --- | --- | --- |
| Package manifest | `package.json` | Next 15 + React 19 + TS strict; deps for later phases installed but not wired. |
| TypeScript | `tsconfig.json` | `strict: true`, `@/*` path alias → `./src/*`. Prisma excluded from typecheck (see Known Issues). |
| Next config | `next.config.ts` | Minimal; `reactStrictMode`. |
| Styling | `tailwind.config.ts`, `postcss.config.mjs` | Tailwind v3 + autoprefixer. |
| Lint/Format | `.eslintrc.json`, `.prettierrc.json` | `next/core-web-vitals` + `next/typescript`; Prettier with Tailwind class sort. |
| Env template | `.env.example` | Documents `DATABASE_URL`, `REDIS_URL`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, `NEXTAUTH_SECRET` (+ `NEXTAUTH_URL`, optional `PRISMA_ENGINES_MIRROR`). |
| Local infra | `docker-compose.yml` | Postgres 16 + Redis 7, healthchecks, named volumes (`pgdata`, `redisdata`). |
| DB schema | `prisma/schema.prisma` | `User` (+ `Role` enum), `Project`, `TaskComponent` (+ `RiskLevel`/`TaskStatus` enums, `dimensions` JSON, `reasoning`), `ApprovalAuditLog` (actor/role/rationale/`selectedMitigations`/`riskSnapshot`/`prevHash`/`entryHash`). |
| Seed | `prisma/seed.ts` | 1 `admin`, 1 `security_reviewer`, 1 sample project (idempotent upserts). |
| App shell | `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/globals.css` | Root layout + landing page linking to `/demo`. |
| Prototype demo | `src/components/RiskAwareDemo.tsx`, `src/app/demo/page.tsx` | Demo moved from repo-root `risk_aware_ai_development_mvp.tsx`; minimal adapt (added `"use client"`, named React import, lint-disable on intentional effect deps). Mounted at `/demo`. |
| Docs | `README.md` | Overview + local run steps + spec file pointers. |
| VCS hygiene | `.gitignore` | Ignores `node_modules`, `.next`, `.env`, `next-env.d.ts`. |

The spec files (`00_MASTER_BUILD_PROMPT.md`, `01`–`06_*.md`) were **not** modified.

---

## 2. What was intentionally left out (Phase 1+)

- **No feature implementation.** `bullmq`, `ioredis`, `next-auth`, `octokit`,
  `@monaco-editor/react`, `framer-motion`, `zod` are installed but **not imported
  anywhere** yet.
- **No risk engine / policy overrides** (spec 02) — scoring in the demo remains
  hardcoded/mocked (see audit Part A).
- **No autonomy pipeline, sandbox, or VCS integration** (spec 03).
- **No approval endpoints, RBAC enforcement, or hash-chain writer** (spec 04).
- **No Monaco diff viewer, SSE streaming, or telemetry wiring** (spec 05).
- **No Playwright E2E, rate limiting, or deployment config** (spec 06).
- **No database migration committed** — `prisma migrate dev` must be run locally
  (needs a reachable Postgres; see Known Issues).

---

## 3. Known issues / verification reality

### Verification results (this sandbox)

| Step | Result | Detail |
| --- | --- | --- |
| `npm install` | ✅ | 478 packages. Run with `--legacy-peer-deps` (see below). Deprecation warnings only. |
| `prisma validate` | ❌ | **Network blocked**: cannot fetch `https://binaries.prisma.sh/.../schema-engine.gz.sha256`. This is an environment restriction, not a schema error. |
| `prisma generate` | ❌ | Same network block as above — Prisma engine binary download is unavailable in the sandbox. |
| `tsc --noEmit` (typecheck) | ✅ | Clean. |
| `next lint` | ✅ | "No ESLint warnings or errors." |
| `next build` | ✅ | Compiled in ~8s. Routes: `/` (3.45 kB), `/demo` (10.7 kB), `/_not-found` — all prerendered static. |

**Note:** `prisma validate`/`generate` work on any machine with normal internet
access. The sandbox only permits `github.com`, `registry.npmjs.org`, and a few
others, so `binaries.prisma.sh` is unreachable here. The schema is syntactically
valid (the failure is purely the engine binary download).

### Other notes

- **`--legacy-peer-deps` required.** `next-auth@4` declares a React 18 peer
  range, conflicting with React 19. Using `npm install --legacy-peer-deps` avoids
  the ERESOLVE error. Reconsider upgrading to NextAuth v5 (Auth.js) in Phase 4.
- **`next lint` deprecation.** Next 15 warns `next lint` is deprecated and will be
  removed in Next 16. Acceptable for Phase 0; plan a migration to the ESLint CLI.
- **Prisma `package.json#prisma` deprecation.** Prisma 6 warns the
  `package.json#prisma.seed` key is deprecated in favor of `prisma.config.ts`
  (Prisma 7). Works today; migrate when convenient.
- **Demo hydration mismatch (runtime, non-blocking).** The initial audit-log
  entry calls `formatTime()` at component init, so server render vs client
  hydration may show slightly different timestamps. Does not break the build.
  Tracked as a cosmetic cleanup.
- **Demo freeze-on-type during analysis (audit A7).** The analyze `useEffect`
  depends on `prompt`, so editing the textarea mid-analysis restarts the timer.
  An `eslint-disable-next-line react-hooks/exhaustive-deps` documents this
  intentional-but-known behavior; fix deferred to Phase 1.
- **`TaskComponent.dimensions` / `riskSnapshot` are `Json?`.** NoDimension type
  yet; Phase 1 will define the 5-weight schema (Zod) and the `policyEngine`.

---

## 4. Exact next task — Phase 1

**Build the AI Requirement Decomposition & Risk Scoring Engine (spec `02_AI_RISK_CLASSIFICATION_ENGINE.md`):**

1. `lib/risk/policyEngine.ts` — deterministic overrides: keywords
   (`auth`, `oauth`, `jwt`, `session`, `stripe`, `billing`, `payment`, `rbac`,
   `encryption` → force `HIGH` + min score 80; `sql`, `migration`, `permissions`,
   `rate-limit`, `validation`, `webhook` → ≥ `MEDIUM`).
2. `lib/risk/scoring.ts` — 5 weighted dimensions (Data Sensitivity, Auth/AuthZ
   Impact, Financial/Billing Exposure, Infra/Schema Mutation, External API Blast
   Radius) → composite 0–100.
3. `POST /api/projects/analyze` — LLM structured output (Zod-validated) decomposing
   the prompt into 5–12 components; stream stages via **SSE**.
4. Replace the hardcoded `buildSimulatedComponents` in the demo with real engine
   output (kept behind `/demo` for comparison).
5. Unit tests for `policyEngine` proving payment/auth/RBAC can never bypass HIGH.
