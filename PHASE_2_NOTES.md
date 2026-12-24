# Phase 2 Notes — Autonomy Pipeline

## Scope and branch provenance

- Arena session branch: `arena/6420c886-risk-aware-ai-development`; Arena fixes this branch name, so `arena/phase-2-autonomy-pipeline` could not be created or used. The PR targets `main` from the session branch and is not merged.
- The supplied checkout and GitHub `main` pointed at `cc9ef8084fded5d7b30168868d5a010dea6a51c1` (Phase 0). GitHub PR #2 (Phase 1) was marked merged into `arena/phase-0-scaffold`, not `main`. Its exact commit `e8429903a0afa5f0939d45664960bd26e0daa09e` was cherry-picked onto the session branch as `dcc7040` before Phase 2; no other branch was changed. The Phase 1 files/tests are therefore present in this PR.
- Specs `00_MASTER_BUILD_PROMPT.md` and `01`–`06_*.md` are unchanged.

## Implemented

| Area | Files | Behavior |
| --- | --- | --- |
| Queue | `lib/queue/connection.ts`, `lib/queue/jobs.ts` | BullMQ + ioredis; lazy Redis connection with `maxRetriesPerRequest: null`; `development` queue consumes `START_DEVELOPMENT`; separate `human-approval-gate` queue receives `HUMAN_APPROVAL_GATE`. Producers validate data with Zod, hash stable job IDs, and retain completed development jobs for 24h/1,000 jobs. Gate jobs are not automatically removed. |
| Router | `lib/autonomy/router.ts`, `lib/autonomy/types.ts` | Pure LOW/MEDIUM/HIGH decisions. LOW generates and verifies. MEDIUM generates, verifies for review, and requires `PEER_REVIEW`. Initial HIGH immediately enters `BLOCKED_APPROVAL`, logs `HIGH_RISK_INTERCEPTED`, and enqueues the gate before any generation or verification. A persisted, trusted `APPROVED` state can unlock HIGH per spec 03; an `APPROVED` field in an untrusted job payload cannot. `REJECTED` stays halted. |
| State | `lib/autonomy/state.ts` | Redis-backed task snapshots (`autonomy:task:<URL-encoded taskId>`, no TTL) plus an in-memory implementation for tests. State includes the latest result/events and optional trusted approval guardrails. The existing Prisma `TaskStatus` enum is not changed; database integration is Phase 3. |
| Worker | `src/workers/devWorker.ts` | Injectable processor plus BullMQ consumer, event logs/progress, retries, and graceful shutdown. HIGH state is saved before gate enqueue; a failed enqueue can retry safely without generating code. |
| Code generation | `lib/ai/codeGenerator.ts` | Structured Zod output: summary, safe implementation/test paths, file contents, guardrail IDs, and `source: llm|fallback`. Optional OpenAI JSON generation; selected controls are injected into the system prompt. Known controls include idempotency, HMAC, parameterized queries, input validation, RBAC and rate limiting. Unknown controls are injected as data and explicitly marked unimplemented by the fallback. |
| Review diff | `lib/autonomy/diff.ts` | Git-style unified diff for MEDIUM, with new-file headers and optional base-file comparison. Stored in the worker result and Redis state; no GitHub PR is opened in Phase 2. |
| Static checks | `lib/sandbox/staticCheck.ts`, `lib/sandbox/semgrep.yml` | Bundled Tree-sitter TypeScript/TSX WASM parses artifacts offline and checks syntax, unsafe eval/Function, shell execution, weak hashes and dynamic SQL. Optional Semgrep CLI uses only the local rules, with metrics/version checks disabled. Semgrep absence is explicitly `SKIPPED`; it does not invalidate a real Tree-sitter PASS. |
| Test sandbox | `lib/sandbox/runner.ts`, `lib/sandbox/command.ts`, `lib/sandbox/types.ts` | Docker runs generated Vitest tests with `--network none`, read-only workspace/dependencies, dropped capabilities, non-root UID, no-new-privileges, PID/memory/CPU limits and a timeout. Captures stdout/stderr, exit code and V8 coverage summary when available. No shell interpolation; temporary directories are removed. |
| Tests | `tests/autonomy/` | Router, guardrail injection/fallback/LLM validation, queue/state mocks, worker routing/interception/retries, diff, Tree-sitter, Semgrep mocks and Docker fallback/flags/coverage. Redis, Docker and Semgrep are not required for unit tests. |

## Routing and verification states

| Tier | Result | Notes |
| --- | --- | --- |
| LOW | `COMPLETED` only when static checks and Docker tests pass; `VERIFICATION_PENDING` when tests are skipped or a custom fallback control is unimplemented; `FAILED` for failed tests/static checks or infrastructure errors. | The fallback never reports a test PASS. |
| MEDIUM | `PEER_REVIEW` after generation, with a unified diff and verification report. | Verification failures/skips remain visible; they do not silently bypass review or merge. |
| HIGH (initial) | `BLOCKED_APPROVAL`; `HUMAN_APPROVAL_GATE` job enqueued. | No generator, static checker or sandbox call. Duplicate interception does not enqueue a second gate job. |
| HIGH (trusted persisted `APPROVED`) | Same generation/verification behavior as LOW; approved guardrails are carried forward. | No Phase 2 endpoint can set this state; the approval service is Phase 3. |

Verification is `PASS` only if both static checks and tests pass and no fallback control is unimplemented. `SKIPPED` means an operation did not run (not a pass); `ERROR` is infrastructure/configuration failure; `FAIL` is a real test/static failure. If static checks fail or error, generated tests are not executed and the test result explicitly says why. Semgrep being absent alone is not an overall skip when Tree-sitter actually ran, but missing Docker tests are.

## What is mocked / fallback

- **LLM:** absent/blank/placeholder `OPENAI_API_KEY` selects a deterministic TypeScript + Vitest mock (`source: fallback`). It generates a generic normalization module and tests, plus working examples for known selected controls. It is not a production implementation of arbitrary requirements. With a configured key, OpenAI failures or invalid/missing guardrail output are errors; they do **not** silently switch to the mock. The live LLM path was not exercised in this sandbox.
- **Docker/network:** default `SANDBOX_MODE=auto` probes Docker and checks for a locally available image; it never pulls or executes untrusted code on the host. If Docker/the image is unavailable, the test result is explicitly `SKIPPED`, `mode: fallback`, `exitCode: null`, `coverage: null`, with a reason. The offline Tree-sitter scan still runs. `docker-only` converts missing Docker/image into `ERROR`; `offline` skips the probe entirely. The sandbox does not claim a PASS for a skipped test.
- **Semgrep:** optional CLI; if unavailable it is explicitly `SKIPPED`. The bundled Tree-sitter parser and deterministic rules still execute offline. Semgrep findings, Docker execution, and Redis integration were mocked in unit tests; no live Redis/Docker/Semgrep was available here.
- **State:** Redis is the Phase 2 persistence layer. Prisma/approval endpoints, hash-chain audit, GitHub PR creation for generated tasks, dashboard/SSE wiring and deployment are not implemented here.

## Run the worker locally

Prerequisites: Node 20+ (Node 22 recommended), npm, Redis 7, and Docker for real generated-test execution. The existing NextAuth/React peer conflict requires `--legacy-peer-deps` when installing.

```bash
npm ci --legacy-peer-deps
cp .env.example .env
# Start Redis only (Postgres is not required for the Phase 2 worker):
docker compose up -d redis
# Optional, for real sandbox tests: pre-pull once; the worker never pulls at runtime.
docker pull node:22-alpine
npm run worker:dev
```

In another terminal:

```bash
npm run worker:enqueue -- LOW "Normalize a display name and reject empty input"
npm run worker:enqueue -- MEDIUM "Add a reviewed data validation helper"
npm run worker:enqueue -- HIGH "Implement a payment webhook"
# Optional deterministic task ID for inspecting state:
TASK_ID=demo-low npm run worker:enqueue -- LOW "Normalize a display name"
redis-cli GET autonomy:task:demo-low
```

The enqueue CLI is only a local example; application/API producers should call `enqueueDevelopment` from `lib/queue/connection.ts`:

```ts
await enqueueDevelopment(queues.development, {
  taskId: "component-1",
  projectId: "project-1",
  title: "Validate a webhook",
  prompt: "Validate the raw webhook payload",
  riskTier: "MEDIUM", // riskLevel is also accepted for Phase 1 components
  selectedMitigations: ["HMAC", "idempotency", "parameterized queries"],
  baseFiles: { "src/webhook.ts": "export const old = true;\n" },
});
```

`taskId` (or Phase 1 `id`) and a tier (`riskTier` or `riskLevel`) are required. `title`, `prompt` or `description` supplies the requirement. Optional fields include `projectId`, `riskScore`, `selectedMitigations`, `baseFiles`, `runId`, `whyRisky`, `whatCouldGoWrong`, and `recommendedAction`. A supplied `runId` allows an intentional rerun; `autonomyState: APPROVED` chooses a distinct default job ID but does not grant approval. Only a trusted service writing `APPROVED` to the state store can unlock HIGH; Phase 3 must implement that service.

Docker mounts the project's installed `node_modules` read-only at `/node_modules` so Vitest and `@vitest/coverage-v8` are available without runtime network access. `SANDBOX_NODE_MODULES` can override the path; `SANDBOX_DOCKER_IMAGE` defaults to `node:22-alpine`. Set `SANDBOX_MODE=offline` for deterministic skips without a Docker probe, or `docker-only` to fail closed when Docker/image is unavailable. Set `SEMGREP_ENABLED=false` to skip the optional CLI explicitly.

## Verification performed

- `npm test` — 99 tests passed (46 Phase 1 + 53 Phase 2), including real offline Tree-sitter parsing and mocked Redis/Docker/Semgrep paths.
- `npm run typecheck` — passed.
- `npm run lint` — passed (Next 15 emits its existing `next lint` deprecation warning).
- `npm run build` — passed; the Phase 1 API routes still compile.
- Live Redis, Docker and Semgrep were unavailable in this sandbox; no live queue, container execution, or external LLM call is claimed.

## Exact next Phase 3 tasks

1. Add a Prisma migration for `PEER_REVIEW` and `VERIFICATION_PENDING` (and a baseline migration if still absent); persist analyzed components and worker state/results/diffs to `Project`/`TaskComponent`, with a Redis-to-Prisma adapter and integration tests.
2. Wire `POST /api/projects/analyze` to persist components and expose a `POST /api/tasks/[id]/start` endpoint that validates ownership and enqueues `START_DEVELOPMENT`; wire the dashboard to real analysis results instead of the prototype simulation.
3. Implement `POST /api/tasks/[id]/approve` and `/reject` with `security_reviewer`/`admin` RBAC, at least one acknowledged mitigation, immutable `ApprovalAuditLog` writes, and a tamper-evident `prevHash`/`entryHash` chain. Only this trusted service may set `APPROVED` and re-enqueue HIGH with `approvedGuardrails` and a distinct run ID.
4. Add peer-review state transitions and authorization for MEDIUM; persist reviewer identity/decision and gate merge on approval. Add audit export (`GET /api/projects/[id]/audit`, JSON/CSV).
5. Implement `lib/vcs/github.ts` with Octokit: branch creation, commit/diff push, and PR creation for verified LOW tasks; draft/blocked PRs for gated tasks where appropriate. Do not auto-merge; attach risk and mitigation metadata.
6. Stream worker events and verification progress via SSE to the dashboard, including the MEDIUM diff viewer and HIGH gate checklist; add end-to-end tests with Redis/Docker available and a live LLM smoke test when credentials are configured.
