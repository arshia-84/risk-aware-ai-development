# Risk-Aware AI Development

> **“Let AI Build. Let Risk Decide.”**

A production-minded MVP where an AI agent's autonomy scales inversely with the
risk of each engineering task: **LOW** risk → full auto-build, **MEDIUM** →
assisted (peer review), **HIGH** → human-gated approval before any code is
generated or deployed.

Phases 0–4 delivered the scaffold, deterministic Risk Engine, autonomy
pipeline, RBAC approval gate with hash-chained audit ledger, SSE analysis,
Monaco diff viewer, approval/audit drawers, Octokit VCS policy, and UI polish.
**Phase 5 (this change) hardens and packages it for launch**: Playwright
end-to-end tests, API rate limiting + consistent Zod/error contracts,
security headers/CSP, a health endpoint, a baseline Prisma migration,
Dockerfile/compose deployment, and honest documentation of every remaining
fallback. See `PHASE_5_NOTES.md` for the verification matrix and launch
checklist, and `DEPLOYMENT.md` for operating the system.

## Spec files (source of truth — do not edit)

- `00_MASTER_BUILD_PROMPT.md` — master MVP specification
- `01_ARCHITECTURE_AND_DATABASE.md`
- `02_AI_RISK_CLASSIFICATION_ENGINE.md`
- `03_AUTONOMOUS_DEV_AND_SANDBOX_RUNNER.md`
- `04_HUMAN_APPROVAL_AND_AUDIT_LEDGER.md`
- `05_FRONTEND_DASHBOARD_AND_LIVE_TELEMETRY.md`
- `06_DEPLOYMENT_AND_LAUNCH_CHECKLIST.md`

Phase notes: `PHASE_0_NOTES.md` … `PHASE_5_NOTES.md` in the repo root.

## Architecture overview

```
Browser UI (Next.js/React, Monaco diff viewer, approval + audit drawers)
   │  POST /api/projects/analyze (+ /stream SSE)        lib/risk/*      Risk Engine
   │  POST /api/tasks/[id]/approve|reject|execute       lib/auth/*      RBAC + actor shim
   │  GET  /api/projects/[id]/audit                     lib/audit/*     SHA-256 hash chain
   │  GET  /api/vcs/status · POST /api/vcs/pull-request lib/vcs/*       Octokit policy
   │  GET  /api/health · rate limiting · Zod contracts  lib/security/*  Phase 5 hardening
   ▼
Governance runtime (lib/governance/runtime.ts)
   ├─ Prisma/PostgreSQL when DATABASE_URL is reachable  (production)
   └─ documented local fallback: JSON-file (or in-memory) audit ledger
        + analyzed-task registry (sandbox/demo mode)
   ▼  on approval (best-effort, never fails the decision)
BullMQ development queue (Redis) ──▶ Worker (src/workers/devWorker.ts)
   codegen → Tree-sitter/Semgrep static checks → Docker sandbox tests
   (each step reports PASS / FAIL / SKIPPED / ERROR honestly)
```

Key invariants (all server-side, never client-trusted):

- **HIGH tasks cannot execute or open PRs** until a `security_reviewer`/`admin`
  approval exists in the append-only audit ledger (409 otherwise).
- **Approvals require ≥1 acknowledged recommended mitigation + a rationale**,
  recorded verbatim in the hash-chained ledger (`prevHash`/`entryHash`).
- **VCS policy by tier**: LOW → ready PR, MEDIUM → draft PR (peer review),
  HIGH → blocked until approved. PRs are never auto-merged; missing
  `GITHUB_TOKEN` fails gracefully and explicitly.
- **Verification never fakes PASS**: no Docker → sandbox tests `SKIPPED`,
  no Semgrep → Semgrep `SKIPPED`, Tree-sitter runs offline.

### Phase 5 hardening summary

- **Rate limiting** (`lib/security/rateLimit.ts`) on analyze, analyze/stream,
  task mutations, VCS, and audit routes: fixed-window per-IP buckets,
  in-memory by default, Redis-backed via `RATE_LIMIT_STORE=redis` with
  automatic in-memory fallback (and a loud log line) if Redis is down.
  Exceeded → `429 { code: "RATE_LIMITED", retryAfterSeconds, … }` + headers.
- **Zod validation on every route** (including the previously ad-hoc execute
  route) with a consistent error contract: 400 `INVALID_INPUT/INVALID_JSON`,
  401 missing actor, 403 RBAC, 404 unknown task, 409 gate conflicts,
  429 rate limited, 500 `INTERNAL_ERROR`.
- **Security headers/CSP** in `next.config.ts` (frame-ancestors `none`,
  `nosniff`, referrer/permissions policies, HSTS; Monaco's jsdelivr host
  explicitly allowed, plus an offline fallback viewer if the CDN is blocked).
- **`GET /api/health`** liveness/readiness probe (no auth, no secrets):
  reports `ok` only with database-backed governance, otherwise `degraded`
  with per-dependency checks (database, persistence, redis, rate limit, VCS).
- **Tree-sitter-in-standalone fix**: WASM grammars are now traced into the
  standalone bundle (`outputFileTracingIncludes`) and resolved from disk —
  previously webpack's `createRequire` stub made packaged executions report
  Tree-sitter `ERROR`. Verified in the Docker layout (cwd = standalone root).

## Quick start

Prerequisites: **Node 20+** (22 recommended). Docker is optional (Postgres/
Redis/sandbox); the no-Docker fallback below runs fully offline.

### One-command (Docker for Postgres + Redis)

```bash
npm install --legacy-peer-deps   # legacy flag needed: pre-existing jest-dom/vitest peer conflict
cp .env.example .env             # defaults work for local docker compose
docker compose up -d             # Postgres 16 + Redis 7 (healthchecked)
npm run prisma:migrate           # or: npx prisma migrate deploy
npm run prisma:seed
npm run dev                      # http://localhost:3000  (UI at / and /demo)
```

Full app+worker in containers instead of host `npm run dev`:
`docker compose --profile full up --build -d` (see `DEPLOYMENT.md`).

### No Docker (deterministic local fallback)

```bash
npm install --legacy-peer-deps
cp .env.example .env
npm run dev:local     # file audit ledger + offline sandbox + no queue side effects
```

With no database/Redis the app still runs end-to-end: approvals persist to
`.governance/audit-ledger.json`, analyzed tasks live in a server-side
registry, sandbox tests report `SKIPPED`. This is a demo mode, not a
production data store — `/api/health` will say `degraded`.

Try the API. Governance calls need a signed-in session (see `PHASE_6_NOTES.md`).
The `x-actor-*` headers below work only when `NODE_ENV` is not `production` and
`ALLOW_DEV_IMPERSONATION=true`; a real session always takes precedence.

```bash
curl -X POST http://localhost:3000/api/projects/analyze \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Add Stripe payment processing with RBAC admin controls"}'

# A developer is refused (403) — RBAC is enforced server-side.
curl -i -X POST http://localhost:3000/api/tasks/payment-integration/approve \
  -H 'Content-Type: application/json' \
  -H 'x-actor-email: developer@example.com' -H 'x-actor-role: developer' \
  -d '{"rationale":"Looks fine.","selectedMitigations":["Verify raw-body webhook HMAC signatures"]}'

# A security reviewer approves after acknowledging a mitigation.
curl -X POST http://localhost:3000/api/tasks/payment-integration/approve \
  -H 'Content-Type: application/json' \
  -H 'x-actor-email: reviewer@example.com' -H 'x-actor-role: security_reviewer' \
  -d '{"rationale":"HMAC + idempotency verified with the payments team.","selectedMitigations":["Verify raw-body webhook HMAC signatures"]}'

# Export the hash-chained audit ledger (JSON, or ?format=csv).
curl 'http://localhost:3000/api/projects/demo-project/audit?format=csv' \
  -H 'x-actor-email: reviewer@example.com' -H 'x-actor-role: security_reviewer'

curl http://localhost:3000/api/health
```

### Handoff prompts (all risk tiers)

After analysis, every task has a **Handoff Prompt**: a governance-signed Markdown brief
for any coding agent (Claude Code, Cursor, Copilot, Aider). It contains the goal, risk
tier, the five risk dimensions, failure modes, required controls, acceptance criteria,
constraints, and a governance record.

```bash
# LOW / MEDIUM: 200 as soon as the task exists.
curl http://localhost:3000/api/tasks/docs-page/handoff -H "cookie: $SESSION_COOKIE"
# -> { "prompt": "# Handoff prompt: …", "format": "markdown", "tier": "LOW", "ready": true }

# HIGH: 409 APPROVAL_REQUIRED until a reviewer approves through the gate.
# After approval, the prompt adds the reviewer's controls, rationale, audit id, and entry hash.
curl -i http://localhost:3000/api/tasks/authentication/handoff -H "cookie: $SESSION_COOKIE"
```

The approval status is read from the append-only audit ledger, never from the client.
In the workspace, each selected task shows a Handoff Prompt section with **Copy Prompt**
and **Download .md** buttons. HIGH tasks show "Approve first" until they are approved.

The earlier Monaco "code" snippet was a placeholder template. It is now labelled
**Template preview (legacy). Not generated code.** The handoff prompt is the output to use.

## Environment variables

See [`.env.example`](.env.example) for the annotated template (required vs
optional marked inline). Summary:

| Variable | Required in prod | Notes |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Postgres for Prisma. Unreachable → file-ledger fallback (reported). |
| `REDIS_URL` | ✅ | BullMQ + trusted state + shared rate limits. Unreachable → side effects reported not-queued. |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL` | ✅ once authN lands | Installed but **not yet wired** — see Known limitations. |
| `GITHUB_TOKEN`, `GITHUB_REPO` | Only for live PRs | Unset/placeholder → explicit `GITHUB_TOKEN_MISSING`. `GITHUB_REPO` also feeds the handoff prompt's project context. |
| `GITHUB_BASE_BRANCH` | Optional | Base branch named in handoff prompts (default `main`). |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Optional | Unset/placeholder → deterministic offline fallbacks. |
| `NEXTAUTH_SECRET` / `NEXTAUTH_URL` | Required in prod | Auth.js sessions (Phase 6). Governance fails closed (501) without the secret. See `PHASE_6_NOTES.md`. |
| `ALLOW_DEV_IMPERSONATION` | Must stay unset in prod | Dev-only `x-actor-*` fallback; ignored when `NODE_ENV=production`. |
| `GOVERNANCE_AUDIT_STORE`, `GOVERNANCE_AUDIT_LEDGER_PATH`, `GOVERNANCE_ENQUEUE` | Optional | Fallback ledger + post-approval queue behaviour. |
| `SANDBOX_MODE`, `SANDBOX_DOCKER_IMAGE`, `SANDBOX_NODE_MODULES`, `SEMGREP_ENABLED` | Optional | Sandbox verification behaviour. |
| `RATE_LIMIT_*` | Recommended | Store (`memory`/`redis`), per-bucket limits, `RATE_LIMIT_TRUST_PROXY_HEADERS` behind your platform proxy. |

## Testing

```bash
npm test                 # Vitest: unit + governance + API-route + jsdom component tests (incl. tests/e2e)
npm run test:watch       # Vitest watch mode
npm run typecheck        # tsc --noEmit
npm run lint             # next lint
npm run build            # production build (standalone output)
npm run verify           # typecheck + lint + test + build in one go
```

### End-to-end (Playwright)

```bash
# 1) Install the browser (one-time; needs network access to the Playwright CDN)
npx playwright install chromium

# 2) API-project E2E against the real production server (no browser needed
#    for this project — it drives the identical 5-step flow over HTTP):
npm run test:e2e

# 3) Full browser UI flow (requires step 1):
npm run test:e2e:ui
npm run test:e2e:all     # both projects
```

What is covered:

- `e2e/api/full-flow.spec.ts` — analyze → tiers (LOW/MEDIUM/HIGH) → HIGH
  execute 409 → developer approve 403 → approve without mitigation 400 →
  approve with mitigation+rationale → audit `chain.verified=true` → execute
  (sandbox honestly `SKIPPED` offline) → VCS `GITHUB_TOKEN_MISSING`; plus
  SSE streaming and `/api/health`.
- `e2e/api/negative-paths.spec.ts` — 403 developer, 409 gate, 400
  no-mitigation, 401 anonymous, 404 unknown task, 400 invalid bodies,
  429 rate limiting.
- `e2e/ui/full-flow.spec.ts` — the same flow through the browser UI
  (approval drawer, mitigation checkbox, chain-verified badge, diff viewer,
  GitHub notice) plus the developer-403 drawer path.
- `tests/e2e/fullFlow.test.ts` — the identical flow in-process through the
  real route handlers (runs everywhere via `npm test`, no server/browser —
  useful in restricted sandboxes where the Playwright browser download is
  blocked; the Phase 5 sandbox verified the flow this way plus the
  Playwright `api` project, and recorded the browser-download block in
  `PHASE_5_NOTES.md`).

The Playwright config builds and starts the production standalone server on
port 3100 with a deterministic credential-free environment (in-memory
ledger, offline sandbox, rate-limit proxy trust for per-test IPs).

Other scripts: `npm run prisma:generate|validate|migrate|seed`,
`npm run db:up|db:down`, `npm run worker:dev`,
`npm run worker:enqueue -- LOW "task prompt"`, `npm run dev:local`.

## Deployment

Production topology (Vercel web + managed Postgres/Redis + separate worker,
or single-host Docker Compose `full` profile), env matrix, monitoring, and
rollback: see [`DEPLOYMENT.md`](DEPLOYMENT.md). Container images:
`Dockerfile` targets `runner` (Next standalone, port 3000) and `worker`
(BullMQ consumer).

## Known limitations (Phase 5)

- **Authentication is session-based (Phase 6).** Auth.js credentials sign-in,
  route protection, and session actors are in place; see `PHASE_6_NOTES.md`.
  Email verification, password reset, and session revocation are Phase 7 items.
- **Database/queue fallbacks are demo-grade.** Without reachable Postgres the
  audit ledger is a local JSON file (loaded once per process — tampering is
  detected on restart/fresh load, and chain verification runs on every
  export); without Redis, post-approval jobs are reported not-queued.
  Live `prisma migrate deploy` + seed and the live Redis/BullMQ worker path
  still need a first run against real infrastructure (baseline migration is
  committed at `prisma/migrations/20261224000000_init`; verify with
  `prisma migrate diff` on first contact — see `PHASE_5_NOTES.md`).
- **Sandbox/SCA verification is environment-dependent.** Docker sandbox tests
  and Semgrep run only where Docker/the CLI exist; otherwise they report
  `SKIPPED` with a reason (Tree-sitter runs offline everywhere). Nothing
  reports a fabricated PASS.
- **GitHub PR creation needs a real token + repo.** Without them the API
  returns explicit `GITHUB_TOKEN_MISSING` / invalid-target responses.
- **Rate limiting is per-instance in memory mode**; use
  `RATE_LIMIT_STORE=redis` for multi-instance deployments, and only enable
  `RATE_LIMIT_TRUST_PROXY_HEADERS` behind a proxy that overwrites
  `x-forwarded-for`.
- **CSP allows `'unsafe-inline'/'unsafe-eval'`** (Next.js bootstrap + Monaco
  workers) and Monaco's jsdelivr CDN; tighten with nonce-based CSP behind a
  proxy when convenient. If the CDN is unreachable the UI falls back to a
  local read-only diff viewer.
- In-memory registries (analyzed tasks, execution artifact cache) are
  single-process; the Prisma-backed paths are the production answer.

## Project structure

```
.
├─ docker-compose.yml        # Postgres 16 + Redis 7 (+ app/worker under --profile full)
├─ Dockerfile                # runner (standalone web) + worker targets
├─ .env.example              # every variable, required vs optional annotated
├─ DEPLOYMENT.md             # topology, env matrix, monitoring, rollback
├─ playwright.config.ts      # E2E: api (HTTP) + ui (browser) projects
├─ e2e/                      # Playwright specs (api/, ui/)
├─ lib/
│  ├─ risk/                  # Risk Engine: scoring, policy overrides, SSE analyze
│  ├─ autonomy/ queue/ sandbox/ ai/   # pipeline, BullMQ, Tree-sitter/Semgrep/Docker checks
│  ├─ auth/ audit/ governance/       # RBAC, hash chain, approval service, runtime wiring
│  ├─ ai/handoffPrompt.ts   # governance-signed Handoff Prompt (all tiers)
│  ├─ vcs/github.ts         # Octokit PR policy (LOW ready / MEDIUM draft / HIGH gated)
│  └─ security/             # Phase 5: rate limiting, HTTP error contract
├─ prisma/                   # schema + baseline migration + seed
├─ src/app/api/              # analyze(+stream), tasks approve/reject/execute,
│                            # projects/[id]/audit, tasks/[id]/handoff, vcs/*, health
├─ src/components/           # workspace UI, Monaco CodeDiff, Approval/Audit drawers
└─ tests/                    # Vitest unit/component/API + security + e2e suites
```

## Status

✅ Phase 0 scaffold · ✅ Phase 1 Risk Engine · ✅ Phase 2 Autonomy Pipeline ·
✅ Phase 3 Governance (RBAC + hash-chain audit) · ✅ Phase 4 Frontend & VCS ·
✅ Phase 5 Hardening & Launch (this change — see `PHASE_5_NOTES.md` for what
is production-ready vs documented fallback, and the launch checklist).
