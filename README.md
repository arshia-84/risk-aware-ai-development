# Risk-Aware AI Development

> **“Let AI Build. Let Risk Decide.”**

A production-minded MVP where an AI agent's autonomy scales inversely with the
risk of each engineering task: **LOW** risk → handoff prompt released
immediately, **MEDIUM** → peer review before merge, **HIGH** → human-gated
approval before its handoff prompt is released.

**The product outputs governance-signed handoff prompts, not code.** An LLM
decomposes requirements into risk-scored tasks (deterministic policy overrides
then pin payments/auth/RBAC-shaped work HIGH regardless of model scores), a
security reviewer approves HIGH tasks through an RBAC gate recorded in a
hash-chained audit ledger, and each released task yields a Markdown handoff
prompt to paste into your own coding agent. See `FINALIZATION_NOTES.md` for
the finalization pass (domain configuration, prompt-only output, required AI
API key) and `DEPLOYMENT.md` for operating the system.

## Spec files (source of truth — do not edit)

- `00_MASTER_BUILD_PROMPT.md` — master MVP specification
- `01_ARCHITECTURE_AND_DATABASE.md`
- `02_AI_RISK_CLASSIFICATION_ENGINE.md`
- `03_AUTONOMOUS_DEV_AND_SANDBOX_RUNNER.md`
- `04_HUMAN_APPROVAL_AND_AUDIT_LEDGER.md`
- `05_FRONTEND_DASHBOARD_AND_LIVE_TELEMETRY.md`
- `06_DEPLOYMENT_AND_LAUNCH_CHECKLIST.md`

Phase notes: `PHASE_0_NOTES.md` … `PHASE_7_NOTES.md` + `FINALIZATION_NOTES.md` in the repo root.

## Architecture overview

```
Browser UI (Next.js/React, approval + audit drawers, handoff prompt section)
   │  POST /api/projects/analyze (+ /stream SSE)        lib/risk/*      Risk Engine (LLM decomposition)
   │  POST /api/tasks/[id]/approve|reject               lib/auth/*      RBAC + session actors
   │  GET  /api/tasks/[id]/handoff                      lib/ai/*        LLM-written signed prompt
   │  GET  /api/projects/[id]/audit                     lib/audit/*     SHA-256 hash chain
   │  GET  /api/health · rate limiting · Zod contracts  lib/security/*  hardening
   ▼
Governance runtime (lib/governance/runtime.ts)
   ├─ Prisma/PostgreSQL when DATABASE_URL is reachable  (production)
   └─ documented local fallback: JSON-file (or in-memory) audit ledger
        + analyzed-task registry (local mode)
   ▼  the only output artifact, per task
Governance-signed handoff prompt (Markdown) ──▶ paste into your coding agent
   (Claude Code, Cursor, Copilot, Aider)
```

Key invariants (all server-side, never client-trusted):

- **HIGH handoff prompts stay locked** until a `security_reviewer`/`admin`
  approval exists in the append-only audit ledger (409 otherwise). LOW/MEDIUM
  prompts release immediately (MEDIUM carries a peer-review-before-merge note).
- **Approvals require ≥1 acknowledged recommended mitigation + a rationale**,
  recorded verbatim in the hash-chained ledger (`prevHash`/`entryHash`) and
  embedded in the released prompt.
- **Deterministic policy overrides run AFTER the LLM**: any component touching
  payments, auth tokens/sessions, RBAC, billing/Stripe, OAuth, JWT, or
  encryption is pinned HIGH (min score 80) no matter what dimensions the model
  returned. Task ids are deterministic (`stableId(prompt, title)`).
- **A real AI API key is required**: Kaya AI by default (`AI_PROVIDER=kaya`,
  `OPENAI_API_KEY`, `OPENAI_BASE_URL=https://kayaai.ir/api`, and
  `OPENAI_MODEL=deepseek/deepseek-v4-flash`). OpenAI, Gemini, and Anthropic
  remain available through `AI_PROVIDER`. Without a key, analyze and handoff fail loudly with
  `503 AI_NOT_CONFIGURED` — there is no silent mock/heuristic fallback outside
  tests (see below).

### Finalization summary

- **Prompt-only output**: the code-generation pipeline (Monaco diff viewer,
  `/api/tasks/[id]/execute`, BullMQ worker, sandbox static checks, Octokit PR
  creation) was removed. The handoff prompt is the sole artifact.
- **Required AI API**: decomposition and handoff text are LLM-generated
  (Kaya AI default; OpenAI, Gemini, and Anthropic optional). No key → `503 AI_NOT_CONFIGURED`
  (health reports `checks.ai.configured: false` and `degraded`). A
  deterministic mock exists only under `ALLOW_MOCK_AI=true` **and**
  `NODE_ENV=test` — used by the test suite, ignored in dev/production.
- **Domain configuration**: one place — `lib/config/appUrl.ts` (`getAppUrl()`:
  `NEXT_PUBLIC_APP_URL` → `NEXTAUTH_URL` → `http://localhost:3000`) — drives
  metadata base URLs, middleware login redirects, and Auth.js host trust.
- **Rate limiting** (`lib/security/rateLimit.ts`) on analyze, analyze/stream,
  task mutations, audit, and auth routes: fixed-window per-IP buckets,
  in-memory by default, Redis-backed via `RATE_LIMIT_STORE=redis` with
  automatic in-memory fallback if Redis is down. Exceeded →
  `429 { code: "RATE_LIMITED", retryAfterSeconds, … }` + headers.
- **Zod validation on every route** with a consistent error contract:
  400 invalid input/JSON, 401 missing actor, 403 RBAC, 404 unknown task,
  409 gate conflicts, 429 rate limited, 502 AI upstream failure,
  503 AI not configured, 500 internal error.
- **Security headers/CSP** in `next.config.ts` (frame-ancestors `none`,
  `nosniff`, referrer/permissions policies, HSTS; no third-party script
  hosts since Monaco was removed).
- **`GET /api/health`** liveness/readiness probe (no auth, no secrets):
  reports `ok` only with database-backed governance **and** a configured AI
  key, otherwise `degraded` with per-dependency checks (database,
  persistence, redis, rate limit, ai).

## Quick start

Prerequisites: **Node 20+** (22 recommended), Postgres for production mode,
and an **AI API key** (Kaya AI by default) — analysis and handoff generation
call the configured LLM and fail with `503 AI_NOT_CONFIGURED` without one.
Docker is optional; the no-Docker local mode below uses the JSON-file ledger.

### One-command (Docker for Postgres + Redis)

```bash
npm install --legacy-peer-deps   # legacy flag needed: pre-existing jest-dom/vitest peer conflict
cp .env.example .env             # fill in OPENAI_API_KEY + your domain (see below)
docker compose up -d             # Postgres 16 + Redis 7 (healthchecked)
npm run prisma:migrate           # or: npx prisma migrate deploy
npm run prisma:seed
npm run dev                      # http://localhost:3000  (UI at /, /dashboard, /dashboard/new)
```

Full app in a container instead of host `npm run dev`:
`docker compose --profile full up --build -d` (see `DEPLOYMENT.md`).

### No Docker (local file mode)

```bash
npm install --legacy-peer-deps
cp .env.example .env             # set OPENAI_API_KEY (required even locally)
npm run dev:local     # file audit ledger at .governance/audit-ledger.json
```

With no database the app still runs end-to-end: approvals persist to
`.governance/audit-ledger.json` and analyzed tasks live in a server-side
registry. This is a local mode, not a production data store — `/api/health`
will say `degraded` until `DATABASE_URL` points at a reachable Postgres.
Note the AI key is required in local mode too: without one, analyze/handoff
return `503 AI_NOT_CONFIGURED` (the deterministic mock is test-only).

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

The prompt text is **LLM-generated** from the task's verified facts (tier,
dimension scores, reasoning, failure modes, approved mitigations, audit
metadata, acceptance criteria, constraints — plus the "paste into your coding
agent" footer). The HIGH-risk gate is enforced server-side before any model
call, and the released markdown is post-checked so the audit ID/hash and
footer survive even if the model drops them. A deterministic template exists
only as the test-only mock path.

## Environment variables

See [`.env.example`](.env.example) for the annotated template (required vs
optional marked inline). Summary:

| Variable | Required in prod | Notes |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Postgres for Prisma. Unreachable → file-ledger fallback (reported). |
| `NEXT_PUBLIC_APP_URL` | ✅ | Your production domain, e.g. `https://app.example.com`. Single source of truth via `lib/config/appUrl.ts` (`getAppUrl()`). |
| `NEXTAUTH_URL` | ✅ | **Same value as `NEXT_PUBLIC_APP_URL`.** Auth.js builds callback/redirect URLs from it; the app itself prefers `NEXT_PUBLIC_APP_URL`. |
| `NEXTAUTH_SECRET` | ✅ | Auth.js session signing secret. Governance refuses requests (501) without it in production. See `PHASE_6_NOTES.md`. |
| `AI_PROVIDER` | Optional | `kaya` (default), `openai`, `gemini`, or `anthropic`. Unset → auto-select the OpenAI-compatible path when `OPENAI_API_KEY` is set, otherwise Gemini/Anthropic by available key. |
| `OPENAI_API_KEY` | ✅ (kaya/openai) | Kaya AI or OpenAI key for analyze + handoff generation. Missing/placeholder → `503 AI_NOT_CONFIGURED`. |
| `OPENAI_BASE_URL` | Optional | Kaya gateway base URL; default `https://kayaai.ir/api` (do not append `/v1`). |
| `OPENAI_MODEL` | Optional | Default `deepseek/deepseek-v4-flash` for Kaya, `gpt-4o-mini` for OpenAI. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Only if `AI_PROVIDER=anthropic` | Default model `claude-sonnet-4-5`. |
| `ALLOW_MOCK_AI` | Must stay unset | Test-only deterministic mock; honoured **only** with `NODE_ENV=test`. Ignored in dev/prod. |
| `REDIS_URL` + `RATE_LIMIT_STORE=redis` | Optional | Shared rate-limit counters across instances. Unset → per-instance in-memory counters. |
| `GOVERNANCE_AUDIT_STORE`, `GOVERNANCE_AUDIT_LEDGER_PATH`, `GOVERNANCE_PROJECTS_PATH`, `GOVERNANCE_ANALYZED_TASKS_PATH` | Optional | Local ledger/registry fallbacks (see `PHASE_7_NOTES.md`). |
| `ALLOW_DEV_IMPERSONATION` | Must stay unset in prod | Dev-only `x-actor-*` fallback; ignored when `NODE_ENV=production`. |
| `RATE_LIMIT_*` | Recommended | Per-bucket limits, `RATE_LIMIT_TRUST_PROXY_HEADERS` behind your platform proxy. |
| `GITHUB_BASE_BRANCH`, `GITHUB_REPO` | Optional | Labels named in handoff-prompt project context (defaults: `main`, unset). |

## Configure your domain

Set these two variables to the **same** public origin (no trailing slash):

```bash
NEXT_PUBLIC_APP_URL="https://app.example.com"
NEXTAUTH_URL="https://app.example.com"
```

- `NEXT_PUBLIC_APP_URL` is the app's canonical origin. `lib/config/appUrl.ts`
  (`getAppUrl()`) reads it first (falling back to `NEXTAUTH_URL`, then
  `http://localhost:3000`) and it drives the app's own absolute URLs —
  `metadataBase` in the root layout and the middleware login redirects, so
  behind a proxy users are sent back to your domain, not the internal host.
- `NEXTAUTH_URL` is what **Auth.js** uses to build its callback and redirect
  URLs (sign-in callback, session redirects). If the two disagree, auth
  callbacks land on the `NEXTAUTH_URL` host while app links use
  `NEXT_PUBLIC_APP_URL` — keep them identical in production. Either one being
  set also enables Auth.js host trust (`resolveTrustHost`); with neither set,
  production rejects unpinned `Host` headers.

## Removed in finalization

The following earlier-phase features were **deleted** (the product outputs
handoff prompts only — no generated code):

- Monaco diff viewer (`src/components/editor/CodeDiff.tsx`, `@monaco-editor/react`)
- Code generation service (`lib/ai/codeGenerator.ts`) and the
  `POST /api/tasks/[id]/execute` route, incl. the autonomy/sandbox/queue
  pipeline (`lib/autonomy/*`, `lib/sandbox/*`, `lib/queue/*`, `src/workers/*`,
  BullMQ)
- GitHub VCS integration (`lib/vcs/github.ts`, `/api/vcs/*` routes, Octokit,
  "Create PR" buttons, VCS status panels, `GITHUB_TOKEN` requirement)
- "Simulated"/template-preview UI labels and related tests

Kept intact: the risk engine + deterministic policy overrides, the Human
Approval Gate (RBAC + hash-chained audit ledger), project persistence, and
handoff prompts — now LLM-generated.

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
  handoff 409 → developer approve 403 → approve without mitigation 400 →
  approve with mitigation+rationale → audit `chain.verified=true` → HIGH
  handoff released with provenance hash; plus SSE streaming and `/api/health`.
- `e2e/api/negative-paths.spec.ts` — 403 developer, 409 gate, 400
  no-mitigation, 401 anonymous, 404 unknown task, 400 invalid bodies,
  429 rate limiting, 503 `AI_NOT_CONFIGURED` when the test mock is off.
- `e2e/ui/full-flow.spec.ts` — the same flow through the browser UI
  (approval drawer, mitigation checkbox, chain-verified badge, handoff
  prompt preview) plus the developer-403 drawer path.
- `tests/e2e/fullFlow.test.ts` — the identical flow in-process through the
  real route handlers (runs everywhere via `npm test`, no server/browser —
  useful in restricted sandboxes where the Playwright browser download is
  blocked; the Phase 5 sandbox verified the flow this way plus the
  Playwright `api` project, and recorded the browser-download block in
  `PHASE_5_NOTES.md`).

The Playwright config builds and starts the production standalone server on
port 3100 with a deterministic environment (in-memory ledger, test-only mock
AI via `ALLOW_MOCK_AI=true` + `NODE_ENV=test`, rate-limit proxy trust for
per-test IPs). The Vitest suite enables the same mock gate in
`tests/setup/node.ts` and additionally covers the fail-loud path (mock off +
no key → 503), provider selection (OpenAI/Anthropic), post-LLM HIGH policy
pinning, and domain-config resolution.

Other scripts: `npm run prisma:generate|validate|migrate|seed`,
`npm run db:up|db:down`, `npm run dev:local`.

## Deployment

Production topology (Vercel web + managed Postgres, or single-host Docker
Compose `full` profile), env matrix, monitoring, and rollback: see
[`DEPLOYMENT.md`](DEPLOYMENT.md). The container image is the Next standalone
server (`Dockerfile` target `runner`, port 3000); there is no worker process
any more. Set `NEXT_PUBLIC_APP_URL`/`NEXTAUTH_URL` to your domain and a real
`OPENAI_API_KEY` for Kaya AI (or another configured provider) — the app is unhealthy without a key.

## Known limitations

- **Authentication is session-based (Phase 6).** Auth.js credentials sign-in,
  route protection, and session actors are in place; see `PHASE_6_NOTES.md`.
  Email verification, password reset, and session revocation are future items.
- **Database fallback is demo-grade.** Without reachable Postgres the audit
  ledger is a local JSON file (loaded once per process — tampering is
  detected on restart/fresh load, and chain verification runs on every
  export). Live `prisma migrate deploy` + seed still need a first run against
  real infrastructure (baseline migration is committed at
  `prisma/migrations/20261224000000_init`; verify with `prisma migrate diff`
  on first contact — see `PHASE_5_NOTES.md`).
- **LLM output varies.** Decomposition dimensions and handoff wording come
  from the model; scores/tiers are then computed deterministically and HIGH
  policy pins are enforced server-side, but prose quality and dimension
  estimates are provider-dependent. Provider failures surface as
  `502 AI_UPSTREAM_FAILED` (no silent fallback, no automatic retry).
- **Rate limiting is per-instance in memory mode**; use
  `RATE_LIMIT_STORE=redis` for multi-instance deployments, and only enable
  `RATE_LIMIT_TRUST_PROXY_HEADERS` behind a proxy that overwrites
  `x-forwarded-for`.
- **CSP allows `'unsafe-inline'` for scripts** (Next.js bootstrap without
  nonces); tighten with nonce-based CSP behind a proxy when convenient.
- In-memory registries (analyzed tasks) are single-process; the Prisma-backed
  paths are the production answer.

## Project structure

```
.
├─ docker-compose.yml        # Postgres 16 + Redis 7 (app under --profile full)
├─ Dockerfile                # runner (standalone web) target only
├─ .env.example              # every variable, required vs optional annotated
├─ DEPLOYMENT.md             # topology, env matrix, monitoring, rollback
├─ FINALIZATION_NOTES.md     # finalization pass: changes, prod env, limitations
├─ playwright.config.ts      # E2E: api (HTTP) + ui (browser) projects
├─ e2e/                      # Playwright specs (api/, ui/)
├─ lib/
│  ├─ risk/                  # Risk Engine: LLM decomposition, scoring, policy pinning, SSE analyze
│  ├─ ai/provider.ts         # AI config gate: keys, providers, test-only mock, 503s
│  ├─ ai/llmHandoff.ts       # LLM-written governance-signed handoff prompts
│  ├─ ai/handoffPrompt.ts    # deterministic template (test mock path) + gate invariants
│  ├─ config/appUrl.ts       # getAppUrl(): NEXT_PUBLIC_APP_URL → NEXTAUTH_URL → localhost
│  ├─ auth/ audit/ governance/       # RBAC/sessions, hash chain, approval service, persistence
│  └─ security/              # rate limiting, HTTP error contract
├─ prisma/                   # schema + baseline migration + seed
├─ src/app/api/              # analyze(+stream), tasks approve/reject/handoff,
│                            # projects/[id]/audit, health
├─ src/components/           # workspace UI, Approval/Audit drawers, handoff section
└─ tests/                    # Vitest unit/component/API + security + e2e suites
```

## Status

✅ Phase 0–7 (scaffold → Risk Engine → autonomy pipeline → governance →
frontend → hardening → auth → project persistence) ·
✅ **Finalization** (this change — domain config, prompt-only output, required
AI API; see `FINALIZATION_NOTES.md`). Phases 2/4's codegen/VCS pieces were
removed by the finalization pass; their phase notes remain as history.
