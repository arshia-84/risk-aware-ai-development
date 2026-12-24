# Phase 4 Notes — Frontend & VCS Integration

## Scope and branch provenance

- Arena session branch: `arena/b8ff277f-risk-aware-ai-development`, branched from
  `main` at `7d4a9b9859de7eba496ca9f80a7a559244127dfb` (after Phases 0–3 were
  merged). The PR targets **`main`** and is intentionally **not merged**.
- Spec documents `00_MASTER_BUILD_PROMPT.md` and `01`–`06_*.md` are **unchanged**.

## What Was Implemented

### 1. Live Frontend Wired to Real APIs (SSE + JSON Fallback)

| Area | Files | Behavior |
| --- | --- | --- |
| Shared UI contracts | `src/types/ui.ts` | Shared TypeScript contracts for `DashboardTask`, `AuditReportClient`, `DecisionResponseClient`, `TaskPrState`, and `ActorRole` mirroring backend schemas. |
| Browser API client | `src/lib/clientApi.ts` | Typed `fetch`-based client (`analyzeProjectStream`, `executeTaskApi`, `submitGateDecisionApi`, `fetchProjectAuditApi`, `fetchProjectAuditCsvApi`, `fetchVcsStatusApi`, `requestTaskPullRequestApi`) supporting injectable `fetcher` for component tests and sending explicit `x-actor-email` / `x-actor-role` headers on governance endpoints. |
| SSE + JSON analysis route | `lib/risk/analyzeEndpoint.ts`, `src/app/api/projects/analyze/route.ts`, `src/app/api/projects/analyze/stream/route.ts` | Unified `handleAnalyzeRequest()` serving JSON by default (preserving Phase 1 contracts) and real `text/event-stream` SSE frames (`event: stage`, `event: result`, `event: done`, `event: error`) when `Accept: text/event-stream`, `?stream=true`, or `body.stream: true` is sent. Automatically registers decomposed components and persists best-effort via Prisma or local registry. |
| Enriched risk pipeline | `lib/risk/{types,schema,llm,enrichment}.ts` | Deterministic enrichment attaches `blastRadius`, `blastRadiusScore`, `potentialConsequences`, `recommendedMitigations`, `riskDimensions`, `category`, and `policyOverride` to every analyzed component, plus broadened deterministic fallback templates (`health`, `crud`, `workspace`). |
| Single-task autonomy execution route | `lib/autonomy/taskExecution.ts`, `lib/autonomy/artifactCache.ts`, `src/app/api/tasks/[id]/execute/route.ts` | Runs Phase 2 code generation, unified diff creation, Tree-sitter static analysis, and sandbox checks for a single task. Enforces **server-side Human Approval Gate verification** against the immutable audit ledger (`409 HUMAN_APPROVAL_REQUIRED` / `TASK_REJECTED` for HIGH tasks until approved). Caches generated artifacts in-process (`globalThis`) for VCS PR attachment. |
| Dynamic analyzed-task governance registry | `lib/governance/{demoCatalog,tasks,prismaTasks,auditLookup,persistAnalysis}.ts`, `lib/audit/prismaStore.ts` | Registers newly analyzed tasks in `globalThis` + best-effort `.governance/analyzed-tasks.json` (when `GOVERNANCE_AUDIT_STORE !== "memory"`) and resolves latest task decisions directly from the append-only audit ledger (`getLatestTaskDecision`), enabling end-to-end approve/reject/audit/execute/VCS flows without PostgreSQL. |
| Live workspace component | `src/components/RiskAwareDemo.tsx`, `src/app/page.tsx`, `src/app/demo/page.tsx` | Removed all remaining simulated demo mocks. Both `/` and `/demo` mount the live `RiskAwareDemo` workspace wired to `/api/projects/analyze` (SSE with automatic JSON fallback), `/api/tasks/[id]/execute`, `/api/tasks/[id]/approve|reject`, `/api/projects/[id]/audit`, `/api/vcs/status`, and `/api/vcs/pull-request`. |

### 2. Monaco Code & Diff Viewer

- **File:** `src/components/editor/CodeDiff.tsx`
- Uses `@monaco-editor/react` (`Editor` and `DiffEditor`) with `vs-dark` theme, TypeScript/JS/SQL/JSON/Markdown auto-detection (`detectLanguage`), and file tabs for multi-file task outputs.
- Supports three view modes: **Code**, **Diff** (side-by-side), and **Unified** diff (from `lib/autonomy/diff.ts`).
- Includes **Copy** (clipboard API + fallback textarea), **Download** (`Blob` file download for source or `.diff`), and a **visible GitHub PR link** (`data-testid="pr-link"`) with PR state badge (`READY` / `DRAFT` / `BLOCKED` / `CREATED`).
- Probes `loader.init()` with a timeout and `MonacoErrorBoundary`; if Monaco's CDN cannot load (offline/sandboxed browsers) or throws, renders an accessible dark-obsidian fallback code/diff viewer instead of breaking the page.
- Displays an explicit, non-silent `githubNotice` (`data-testid="github-notice"`) whenever `GITHUB_TOKEN` is missing or PR creation is blocked.

### 3. Human Approval Gate Drawer & Audit Ledger Drawer

- **Files:** `src/components/governance/ApprovalDrawer.tsx`, `src/components/governance/AuditLedgerDrawer.tsx`
- Replaces the old inline approval cards with a Framer Motion slide-over `ApprovalDrawer` (`role="dialog"`, `aria-modal="true"`, Escape/backdrop close) displaying:
  - **Threat Summary** (`whyRisky`, `whatCouldGoWrong`, `potentialConsequences`, deterministic `policyOverride`).
  - **Blast Radius** (visual meter, `blastRadiusScore/100`, affected layers, and all 5 weighted risk dimensions).
  - **Mitigation Checkboxes** (must acknowledge ≥ 1 recommended mitigation to unlock approval).
  - **Reviewer Rationale** (min 5 characters, written verbatim to the immutable audit ledger) and **Acting Reviewer Identity** selector (`security_reviewer`, `admin`, `developer` to demonstrate server-side RBAC `403`).
  - **Live SHA-256 Chain-Verified Status** fetched from `GET /api/projects/[id]/audit`, including refresh control, store durability indicator (`file (durable)` / `prisma` / `memory`), head hash, and per-task decision history.
  - Calls real `POST /api/tasks/[id]/approve` and `POST /api/tasks/[id]/reject`; API errors keep the task locked and surface inline alerts.
- Added `AuditLedgerDrawer` slide-over panel for inspecting the full project audit ledger and exporting compliance **JSON** or **CSV** from `GET /api/projects/[id]/audit`.

### 4. Octokit GitHub VCS Integration

- **Files:** `lib/vcs/github.ts`, `src/app/api/vcs/status/route.ts`, `src/app/api/vcs/pull-request/route.ts`
- Implements Git Data API branch/blob/tree/commit creation and Pull Request opening via `octokit` (auto-merge is **never** enabled):
  - **LOW risk:** Ready-to-merge PR (`draft: false`, labels `["risk:low", "autonomy:auto-build"]`; downgraded to draft if verification failed).
  - **MEDIUM risk:** Draft PR requiring peer review (`draft: true`, labels `["risk:medium", "requires:peer-review", "autonomy:assisted"]`).
  - **HIGH risk:** Blocked (`409 HUMAN_APPROVAL_REQUIRED`) until the **server-side Human Approval Gate** clears against the audit ledger — client-sent `approvalStatus` is never trusted. Rejected HIGH tasks are permanently barred from opening PRs (`409 TASK_REJECTED`). Once approved and verified, opens a guardrailed PR with reviewer rationale, acknowledged mitigations, and SHA-256 audit entry hash embedded in the PR body. Optional `openBlockedDraftPr: true` opens a clearly marked blocked draft PR for visibility only.
  - **Missing/placeholder `GITHUB_TOKEN`:** Fails gracefully and explicitly (`status: "missing_token"`, `code: "GITHUB_TOKEN_MISSING"`, HTTP `200` on PR route; `githubConfigured: false` with clear `reason` on `GET /api/vcs/status`). Never silent and never throws uncaught.
  - **Repository targeting:** Accepts `repo: "owner/repo"` or `{ owner, repo }` or `GITHUB_REPO` env var.
  - **Graceful API errors:** Octokit failures return structured `502 GITHUB_API_ERROR` rather than crashing.

### 5. Framer Motion Polish

- **Files:** `src/components/analysis/AnalysisScanner.tsx`, `src/components/analysis/RadialRiskGauge.tsx`, `src/components/RiskAwareDemo.tsx`, `src/components/governance/ApprovalDrawer.tsx`, `src/components/governance/AuditLedgerDrawer.tsx`
- Animated live SSE stage scanner with moving scan beam, progress bar, per-stage status pills (`parse → decompose → score → policy → aggregate`), and transport badge (`SSE STREAM` vs `JSON FALLBACK`).
- Animated SVG radial risk gauge (`RadialRiskGauge`) with smooth spring transitions across `LOW` / `MEDIUM` / `HIGH` tiers.
- Framer Motion `AnimatePresence` and `layout` transitions across task cards, risk badges, telemetry counters, and slide-over drawers.

### 6. Automated Test Coverage

- Added Vitest 4 dual-project DOM test harness (`vitest.config.ts`, `tests/setup/dom.ts`, `tests/setup/vitest.d.ts`) with `jsdom`, `@testing-library/react`, `@testing-library/dom`, `@testing-library/jest-dom`, and `@testing-library/user-event`.
- New test suites:
  - `tests/components/ApprovalDrawer.test.tsx` (4 tests) — rendering, threat/blast-radius/chain display, mitigation-gating approve flow + API call + audit refresh, RBAC 403 error display & reject flow, audit refresh + Escape close.
  - `tests/components/CodeDiff.test.tsx` (4 tests) — language detection, fallback code/diff/unified views, file tab switching, clipboard copy, file download, visible PR link + status badge, explicit `githubNotice` when `GITHUB_TOKEN` is absent.
  - `tests/components/RiskAwareDemo.test.tsx` (1 full integration UI test) — VCS missing-token banner, live analysis via API, opening ApprovalDrawer for HIGH task, executing LOW task into `CodeDiff`, and PR `GITHUB_TOKEN_MISSING` notice.
  - `tests/vcs/github.test.ts` (15 unit tests with mocked Octokit) — token/placeholder detection, repo parsing, risk policy matrix, graceful `GITHUB_TOKEN_MISSING`, HIGH blocked/rejected gating, LOW ready-to-merge PR, MEDIUM peer-review draft PR, approved HIGH guardrailed PR with SHA-256 audit provenance, optional blocked draft PR, and Octokit error handling.
  - `tests/api/phase4Routes.test.ts` (3 API integration tests) — SSE analyze stream (`stage`/`result`/`done`), full LOW execute + HIGH blocked (`409`) -> approve -> audit chain verified -> HIGH execute (`200`), and server-side spoofed-approval rejection (`409`) + graceful `GITHUB_TOKEN_MISSING`.

---

## Live vs. Fallback / Mocked Behavior

| Capability | Live Behavior | Fallback / Mocked Behavior |
| --- | --- | --- |
| Risk decomposition & scoring | Runs real deterministic 5-dimension scoring + policy engine (`lib/risk/pipeline.ts`) over HTTP (`POST /api/projects/analyze`). | Uses deterministic keyword heuristic engine (`source: "fallback"`) unless `OPENAI_API_KEY` is configured; LLM path calls OpenAI structured JSON API when set. |
| SSE streaming analysis | Real `text/event-stream` SSE (`event: stage`, `result`, `done`) on `/api/projects/analyze/stream` and `/api/projects/analyze` (when negotiated). | `clientApi.ts` automatically falls back to plain JSON `/api/projects/analyze` if SSE is unavailable. |
| Code generation & static checks | Real `POST /api/tasks/[id]/execute`, real Tree-sitter AST static checks (`lib/sandbox/staticCheck.ts`), real unified diffs (`lib/autonomy/diff.ts`). | Code synthesis uses deterministic template generator when `OPENAI_API_KEY` is absent; Docker test execution reports `SKIPPED` honestly when Docker daemon is unavailable. |
| Human Approval Gate & Audit Ledger | Real RBAC + hash-chained SHA-256 ledger via `/api/tasks/[id]/approve|reject` and `/api/projects/[id]/audit`. | Falls back to local JSON file `.governance/audit-ledger.json` (git-ignored) + in-process task registry / `.governance/analyzed-tasks.json` when PostgreSQL (`DATABASE_URL`) is not configured. Actor identity uses `x-actor-email` / `x-actor-role` headers in non-production (production fails closed with `501` unless `GOVERNANCE_TRUST_ACTOR_HEADERS=true`). |
| Monaco Editor (`CodeDiff.tsx`) | Real `@monaco-editor/react` `Editor` and `DiffEditor` when browser workers/CDN load. | Automatically renders dark-obsidian fallback code/diff viewer if Monaco CDN cannot load (e.g., offline/sandboxed environment) or throws. |
| GitHub VCS PR creation | Real Octokit Git Data API + Pull Request creation when `GITHUB_TOKEN` and repo (`GITHUB_REPO` or request target) are configured. | Returns explicit `GITHUB_TOKEN_MISSING` (`200`) and surfaces a warning banner in the UI when `GITHUB_TOKEN` is absent/placeholder. Unit tests inject a mocked `OctokitLike` client. |

---

## What Requires Real Tokens, Database, Redis, or Docker

1. **`OPENAI_API_KEY`** — Enables live OpenAI structured-output requirement decomposition (`lib/risk/llm.ts`) and live LLM code synthesis (`lib/ai/codeGenerator.ts`). Without it, the deterministic fallback engines run cleanly and report `source: "fallback"`.
2. **`GITHUB_TOKEN` + `GITHUB_REPO` (or explicit `owner`/`repo`)** — Required to push branches, commit generated files, and open real GitHub pull requests via Octokit. Without `GITHUB_TOKEN`, VCS endpoints report `GITHUB_TOKEN_MISSING` clearly and never fail silently.
3. **`DATABASE_URL` (PostgreSQL + generated Prisma client)** — Required to persist `Project`, `TaskComponent`, `User`, and `ApprovalAuditLog` rows in PostgreSQL rather than the local `.governance/` file fallback. Note: `prisma generate` / `prisma migrate` could not be executed in this sandbox (Prisma engine binary CDN blocked).
4. **`REDIS_URL` (Redis)** — Required for BullMQ background job queueing (`src/workers/devWorker.ts`) and Redis-backed autonomy state persistence during approval side effects.
5. **Docker daemon** — Required for the isolated container test runner (`lib/sandbox/runner.ts`). Without Docker, static AST checks still execute, while containerized tests report `SKIPPED` explicitly.

---

## Verification Performed

| Check | Result |
| --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | ✅ Clean (0 errors) |
| `npm run lint` (`next lint`) | ✅ Clean (0 warnings, 0 errors; known Next 15 deprecation notice) |
| `npm test` (`vitest run`) | ✅ **22 test files, 199/199 tests passed** (172 Phases 1–3 + 27 new Phase 4 tests across `unit` and `components` projects) |
| `npm run build` (`next build`) | ✅ Production build succeeded; all routes (`/`, `/demo`, `/api/projects/analyze`, `/api/projects/analyze/stream`, `/api/projects/[id]/audit`, `/api/tasks/[id]/approve`, `/api/tasks/[id]/reject`, `/api/tasks/[id]/execute`, `/api/vcs/status`, `/api/vcs/pull-request`) compiled cleanly |
| Live HTTP smoke test (`next start`) | ✅ `/` and `/demo` returned `200`; SSE `/api/projects/analyze/stream` emitted `text/event-stream` with `stage`/`result`/`done`; LOW task executed `200`; HIGH task blocked `409` -> approved `200` -> audit chain verified `true` -> HIGH task executed `200`; VCS with `GITHUB_TOKEN=""` returned explicit `githubConfigured: false` and `200 GITHUB_TOKEN_MISSING` for LOW PR |
| PostgreSQL / Prisma live DB | ⚠️ Not executed in sandbox (no PostgreSQL server, `prisma generate` blocked by CDN) |
| Redis / BullMQ live queue | ⚠️ Not executed in sandbox (no Redis server; side effects report explicit warning) |
| Live GitHub PR creation | ⚠️ Verified via mocked Octokit unit tests and missing-token/API-error live checks (no PR opened against external repo during smoke test) |

---

## Known Limitations

1. **Authentication remains header-based in non-production.** `lib/auth/actor.ts` resolves identity from `x-actor-email` / `x-actor-role` (failing closed with `501` in production unless `GOVERNANCE_TRUST_ACTOR_HEADERS=true`). Real NextAuth.js / Auth.js session authentication is deferred to Phase 5 hardening/deployment.
2. **Monaco offline workers.** `@monaco-editor/react` loads Monaco assets from CDN by default; in air-gapped environments the built-in fallback viewer preserves full code/diff usability.
3. **In-process task artifact cache & local task registry.** Without PostgreSQL, analyzed tasks and generated execution artifacts live in `globalThis` (+ git-ignored `.governance/` files), which is suitable for single-node local demos but not horizontally scaled multi-instance deployments.
4. **No real DB migration executed.** `prisma/schema.prisma` was intentionally kept unchanged across Phases 3–4; a real deployment must run `prisma migrate deploy` against PostgreSQL.
5. **MEDIUM peer-review workflow** creates draft PRs requiring peer review and displays diffs in `CodeDiff.tsx`, but full multi-reviewer assignment / GitHub review status webhooks are not wired yet.

---

## Exact Next Tasks (Phase 5 — Security Hardening, E2E Testing & Deployment)

1. **Playwright E2E suite (`06_DEPLOYMENT_AND_LAUNCH_CHECKLIST.md`):** Automate the full 5-step browser flow (*Input Spec -> Analyze -> Start Dev -> Verify High-Risk Block -> Approve as Security Reviewer in ApprovalDrawer -> Verify Completion & Audit Chain Verified*).
2. **Production Authentication & Security Hardening:** Replace the header actor shim in `lib/auth/actor.ts` with NextAuth.js (Auth.js) sessions + server-side role lookup from PostgreSQL `User.role`; remove `GOVERNANCE_TRUST_ACTOR_HEADERS` opt-in in production; add CSRF/origin protection and rate limiting on `/api/projects/analyze`, `/api/tasks/[id]/execute`, and `/api/vcs/pull-request`.
3. **Database Migration & Multi-Instance Persistence:** Run `prisma generate` and create/apply the Prisma baseline migration against PostgreSQL; add a DB-level transactional/advisory lock on `ApprovalAuditLog` appends; move task artifact cache from in-process `globalThis` to PostgreSQL/S3/Redis.
4. **Audit Chain Anchoring & CLI:** Add periodic signed head-hash export / KMS anchoring and a CLI audit-chain verification command (`npm run audit:verify`).
5. **Live Infrastructure & Deployment (`docker-compose.yml` + cloud deploy):** Add a local one-command `docker-compose.yml` (Next.js web + BullMQ worker + Redis + PostgreSQL + Docker socket runner), verify live end-to-end flows with real `OPENAI_API_KEY`, `GITHUB_TOKEN`, `DATABASE_URL`, `REDIS_URL`, and `NEXTAUTH_SECRET`, and deploy web app (Vercel/Render) + worker/Redis/Postgres (Railway/Fly.io).
