# Phase 5 Notes — Hardening & Launch

## Scope and branch provenance

- Arena session branch: `arena/c2f611ef-risk-aware-ai-development`, branched
  from `main` at `d5c7a37da5cd55fb410fc2bee6e257884c8a362d`. The PR targets
  **`main`** and is intentionally **not merged** (awaiting review).
- Spec documents `00_MASTER_BUILD_PROMPT.md` and `01`–`06_*.md` are
  **unchanged** (verified with `git diff --name-only` before commit).
- Sandbox constraints discovered while verifying (all recorded below, nothing
  faked): no Docker daemon/binary, no Redis/Postgres binaries, outbound
  network restricted to GitHub/npm/PyPI hosts — which blocks the Prisma
  engine CDN (`binaries.prisma.sh`) and the Playwright browser CDN.

## What was implemented

### 1. End-to-end tests (Playwright + deterministic in-process twin)

| Piece | Files | Notes |
| --- | --- | --- |
| Playwright config | `playwright.config.ts` | Two projects: `api` (HTTP via request context, **no browser needed**) and `ui` (Chromium). `webServer` builds + runs the production standalone bundle on :3100 with a deterministic credential-free env (memory ledger, offline sandbox, `GOVERNANCE_ENQUEUE=false`, test-only header-trust + proxy-trust for per-test rate-limit IPs). |
| API flow spec | `e2e/api/full-flow.spec.ts` | Full 5-step flow: analyze → tiers (LOW+MEDIUM+HIGH present) → HIGH execute **409** → developer approve **403** → no-mitigation approve **400** → approve (mitigation+rationale) → audit `verified=true`, head hash matches → execute (honestly `SKIPPED` sandbox offline) → VCS status + PR `GITHUB_TOKEN_MISSING`. Plus SSE stream + `/api/health` tests. |
| Negative spec | `e2e/api/negative-paths.spec.ts` | 403 developer, 409 gate, 400 no-mitigation, 401 anonymous, 404 unknown task, 400 invalid bodies, 429 rate-limited (real flood until limited). |
| Browser spec | `e2e/ui/full-flow.spec.ts` | Same flow through the UI (drawer, mitigation checkbox, rationale, chain-verified badge, execute, diff viewer, GitHub notice) + developer-403 drawer path. Selectors mirror the jsdom component tests. |
| Scripts | `package.json` | `test:e2e` (api project), `test:e2e:ui`, `test:e2e:all`, `dev:local`, `verify`. |
| In-process twin | `tests/e2e/fullFlow.test.ts` (Vitest) | Identical flow through the real route handlers with an isolated file ledger; runs in `npm test` everywhere — this is the deterministic proof used in browser-less sandboxes. |

**Execution result in this sandbox:** `test:e2e` (api) **9/9 passed** against
a fresh production build. `test:e2e:ui` **could not launch a browser**:
`npx playwright install chromium` fails to download (CDN unreachable from the
sandbox; `Executable doesn't exist at ~/.cache/ms-playwright/...` at launch).
The UI spec is therefore *written and selector-validated via the jsdom suite*,
but its first real browser run still needs a machine with CDN access
(`npx playwright install chromium && npm run test:e2e:ui`).

### 2. Security & hardening

- **Rate limiting** (`lib/security/rateLimit.ts`), applied to
  `/api/projects/analyze` (30/min), `.../analyze/stream` (20/min),
  `/api/tasks/[id]/*` (120/min), `/api/vcs/*` (60/min), and audit export
  (120/min); all overridable via `RATE_LIMIT_*` env (see `.env.example`).
  In-memory fixed-window by default; `RATE_LIMIT_STORE=redis` uses shared
  Redis counters with a 500 ms timeout and **automatic in-memory fallback**
  (logged, surfaced as `redis-fallback-memory`, reported by `/api/health`).
  `x-forwarded-for` is honoured only with `RATE_LIMIT_TRUST_PROXY_HEADERS=true`
  (anti-spoofing). Exceeding → `429` + `Retry-After`/`X-RateLimit-*` headers.
- **Zod on every route.** The previously ad-hoc execute route now validates
  param + body (`riskTier` enum, bounded strings/arrays/`baseFiles`, ≤50
  files); approve/reject/audit params validated; analyze/VCS already had
  schemas. Consistent errors via `lib/security/http.ts`:
  400 `INVALID_INPUT/INVALID_JSON`, 401 actor, 403 RBAC, 404 task,
  409 gate conflicts, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`
  (approve/reject/execute/VCS-PR handlers gained try/catch → JSON 500s
  instead of platform HTML error pages).
- **Security headers/CSP** in `next.config.ts` for all paths: CSP
  (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`,
  Monaco's `cdn.jsdelivr.net` explicitly allowed for script/connect/worker,
  `ws:` only for dev HMR), `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy`, `Permissions-Policy`, HSTS. Verified live with `curl -I`
  against the standalone server. Monaco rendering inside a real browser was
  **not** verifiable here (no browser); the built-in fallback viewer covers
  CDN-blocked cases by design.
- **Audit tamper detection re-verified through the real routes**
  (`tests/security/hardeningRoutes.test.ts`): approve → audit `verified=true`;
  rewrite a rationale in the ledger file → fresh store (= process restart) →
  audit route reports `verified=false`. Caveat documented in README: the
  file store caches entries after first load, so on-disk tampering in a
  long-running fallback process is detected at restart; the Prisma store
  reads from Postgres on every export.
- **Health endpoint** `GET /api/health` (new): liveness 200 always; body
  distinguishes `ok` (Prisma mode) from `degraded` (fallbacks) with checks
  for database, persistence mode/ledger durability, Redis ping (500 ms),
  rate-limit store, VCS configured-bool, sandbox mode. Never leaks secret
  values (test asserts with a canary token).
- **Closing the authN gap (exact remaining work)** — `next-auth` is installed
  but unused; `lib/auth/actor.ts` still resolves `x-actor-*` headers and
  fails closed (501) in production without the explicit shim flag:
  1. Add `src/app/api/auth/[...nextauth]/route.ts` with a provider
     (NextAuth credentials/OAuth **or** Clerk — pick one; do not run both).
  2. Persist `User.role` from the session claims (Prisma `User` table is
     already authoritative in `lib/governance/prismaTasks.ts`).
  3. Replace `resolveActor()`'s header parsing with a server-session read
     (`getServerSession` / Clerk `auth()`), keeping the same
     `{ email, role } → RBAC` contract the routes already consume.
  4. Delete the header-trust path + `GOVERNANCE_TRUST_ACTOR_HEADERS`, keep
     the 501 fail-closed behaviour for missing sessions (as 401), update
     `actor.test.ts` + E2E identity helpers, and set
     `NEXTAUTH_SECRET`/`NEXTAUTH_URL` (already in `.env.example`).
  Until step 3 lands, production must either stay private or run with the
  shim flag — both are called out as launch gates in `DEPLOYMENT.md`.

### 3. Deferred infrastructure reconciliation (attempted, honestly reported)

| Item | Attempt in this sandbox | Result | Status |
| --- | --- | --- | --- |
| Docker (`docker info`, compose) | `docker: command not found` | No daemon/binary → compose stack, Dockerfile build, and Docker sandbox execution **not run** | ⏳ local/live |
| Prisma validate/generate/migrate diff/migrate status | All fail downloading schema-engine: `request to https://binaries.prisma.sh/… failed, reason: Client network socket disconnected` | Engine CDN unreachable (allowlist). Baseline migration hand-authored instead (below); **no live migration/seed claimed** | ⏳ local/live |
| Baseline migration | Authored `prisma/migrations/20261224000000_init/migration.sql` + `migration_lock.toml` mirroring `prisma/schema.prisma` (incl. new `PEER_REVIEW`/`VERIFICATION_PENDING` enum values aligning the DB with runtime autonomy states) | **Unverified against a real Postgres** — first live step must be `prisma migrate deploy` + `prisma migrate diff --from-local-migrations …` ⇒ `No difference detected` | ⏳ verify on first DB |
| Redis/BullMQ live path | `redis-server`/`redis-cli` absent; `REDIS_URL=redis://127.0.0.1:6399 npx tsx src/workers/enqueueExample.ts` → `Error: Connection is closed.` (fast fail, no fake queueing) | Worker/live queue **not verified**; mocked-queue unit tests pass; approval side-effects degrade with explicit warnings (existing Phase 3 behaviour, unchanged) | ⏳ local/live |
| Docker sandbox runner | Default `auto` mode probed at runtime | `SKIPPED — "Docker is unavailable; generated tests were not executed. No host execution is performed."` | ✅ honest skip |
| Semgrep | binary absent | `SKIPPED — "Semgrep is unavailable; offline Tree-sitter checks still run"` | ✅ honest skip |
| Tree-sitter (offline) | Found a real packaging bug via the standalone server: webpack's `createRequire` stub (`module.createRequire failed parsing argument`) + untraced grammar WASM made packaged executions report Tree-sitter `ERROR`. Fixed in `lib/sandbox/staticCheck.ts` (filesystem-first resolution) + `outputFileTracingIncludes` | Re-verified in Docker layout (cwd = standalone root): **Tree-sitter `PASS`**, overall verification `SKIPPED` (tests), state `VERIFICATION_PENDING` | ✅ fixed + verified |
| GitHub live PR | No token (by design in tests) | `GET /api/vcs/status` → `githubConfigured:false` + reason; PR route → 200 `missing_token`/`GITHUB_TOKEN_MISSING` (with a valid target) | ✅ graceful; live PR needs token+repo (see DEPLOYMENT.md) |
| OpenAI live calls | No key | Deterministic fallback decomposition/codegen used everywhere (`source: "fallback"`) | ✅ by design |

No test was marked PASS for anything that did not actually run: sandbox
tests assert `SKIPPED`, Semgrep `SKIPPED`, UI E2E launch failure is recorded
above rather than hidden.

### 4. Deployment & operations

- `Dockerfile`: multi-target `runner` (Next standalone, non-root, port 3000,
  WASM grammars copied explicitly) and `worker` (`tsx src/workers/devWorker.ts`).
  The standalone *layout* was verified locally (Playwright webServer + manual
  curl run with cwd = standalone root); the actual `docker build` was not
  runnable without Docker.
- `docker-compose.yml`: unchanged default (Postgres+Redis); new opt-in
  `--profile full` services `app`/`worker` wired to the Dockerfile targets
  with healthcheck-gated depends_on and Redis-backed rate limiting.
- `DEPLOYMENT.md` (new): Vercel + Railway/Fly/Render topology, single-host
  compose path, full env matrix, production auth gate, monitoring
  (health checks, chain-verification alerting, log prefixes, queue depth),
  and rollback guidance.
- `.env.example`: rewritten — every consumed variable, grouped
  required/optional/fallback, including the Phase 5 `RATE_LIMIT_*` set.
- Install note: `npm install` needs `--legacy-peer-deps` (pre-existing
  `@testing-library/jest-dom@8` ↔ `vitest@4` peer conflict; documented in
  README + Dockerfile).

### 5. Cleanup

- No `TODO/FIXME/XXX` markers exist in `src/lib/tests` (none added).
- Orphan scan: every `lib/**/*.ts` module has ≥1 importer; nothing removed.
- No `.env` is tracked or present locally; `.gitignore` gained Playwright
  output dirs (stale `test-results/` removed).
- One pre-existing test updated for the hardened route signature:
  `tests/api/phase4Routes.test.ts` now passes a `NextRequest` to
  `GET /api/vcs/status` (Next's build-time route-type check rejects the old
  zero-arg handler type). No assertions changed.
- Spec files (`00_…`, `01`–`06_*.md`) untouched (verified via git diff).

## Verification results (this sandbox, 2026-12-24)

| Command | Result |
| --- | --- |
| `npm install --legacy-peer-deps` | ✅ (plain `npm install` fails on the pre-existing peer conflict — documented) |
| `npm run typecheck` | ✅ |
| `npm run lint` | ✅ (only Next's `next lint` deprecation notice) |
| `npm test` | ✅ **220 passed** (199 pre-existing + 21 new: rate-limit units, hardening routes incl. tamper-through-real-routes, in-process E2E) |
| `npm run build` | ✅ standalone output produced; WASM grammars traced into it |
| `npm run test:e2e` (Playwright api project, prod server) | ✅ **9/9 passed** |
| `npm run test:e2e:ui` | ⚠️ 2 failed **at browser launch only** — Chromium download blocked in sandbox (see §1); selectors validated by jsdom suite |
| Manual curl smoke (standalone, Docker layout) | ✅ CSP/security headers present; `/api/health` degraded-on-fallback shape; LOW execute → Tree-sitter PASS, Semgrep SKIPPED, sandbox SKIPPED, overall SKIPPED |
| Docker / Prisma / Redis live paths | ⚠️ attempted, environment-blocked — see §3 table (nothing claimed) |

## Production-ready vs fallback

| Area | Production-ready today | Fallback / not yet |
| --- | --- | --- |
| Risk engine + autonomy routing + codegen | ✅ deterministic, policy overrides, SSE/JSON | OpenAI path needs a key (fallback otherwise) |
| Approval gate + RBAC logic | ✅ server-side, ledger-verified | Identity source is the header shim — **no real authN yet** |
| Audit ledger | ✅ hash chain + verification + JSON/CSV export | Postgres-backed only when DB reachable; file fallback otherwise |
| VCS policy | ✅ tier policy, gate re-verified server-side | Live PR creation needs `GITHUB_TOKEN` + target repo |
| Verification | ✅ Tree-sitter offline (now incl. standalone), honest SKIPPED | Docker sandbox + Semgrep need their runtimes installed |
| Queue/worker | ✅ mocked-tested; code paths complete | Live Redis/BullMQ run unverified (no Redis/Docker here) |
| Rate limiting | ✅ memory + Redis modes, tested incl. Redis-down fallback | Redis happy-path unverified here; memory is per-instance |
| Deployment artifacts | ✅ Dockerfile/compose profiles/standalone layout verified | Image build + `migrate deploy` need a Docker/DB environment |
| E2E | ✅ API project + in-process suite green | Browser UI project first run pending CDN access |

## Launch checklist (short)

1. [ ] Wire NextAuth (or Clerk) sessions per §2; remove header trust; set
       `GOVERNANCE_TRUST_ACTOR_HEADERS` unset/false in production.
2. [ ] Provision Postgres + Redis; `prisma migrate deploy` and confirm
       `migrate diff` prints `No difference detected`; `prisma:seed`.
3. [ ] Set `RATE_LIMIT_STORE=redis` + `RATE_LIMIT_TRUST_PROXY_HEADERS=true`
       behind the platform proxy; verify a 429 smoke test.
4. [ ] Run the worker (`worker` image) against the same Redis; enqueue one
       LOW/MEDIUM/HIGH job each and watch verification statuses end-to-end.
5. [ ] Install Docker + Semgrep where the worker runs (or accept documented
       SKIPPED semantics); confirm a generated test suite actually executes.
6. [ ] Create the GitHub token/repo; open one PR per tier and confirm
       draft/ready/blocked labelling; confirm no auto-merge anywhere.
7. [ ] `npx playwright install chromium && npm run test:e2e:all` green,
       including the two UI specs, on the release candidate.
8. [ ] Point platform health checks at `/api/health`; alert on sustained
       `degraded` and on any `chain.verified=false`.
9. [ ] Rotate/remove every secret from developer `.env` files; confirm the
       deployed env matches the `.env.example` matrix and nothing else.
10. [ ] Smoke the CSP in a real browser (Monaco loads from jsdelivr or the
        fallback viewer engages cleanly) before announcing the launch.

---

## Addendum (post-Phase-6): placeholder code snippet replaced

The workspace's Monaco panel previously showed a placeholder comment for tasks with no generated code. That
text looked like real output. It is now labelled "Template preview (legacy). Not generated code." The
handoff prompt (`GET /api/tasks/[id]/handoff`, see `PHASE_6_NOTES.md` §10) is the output to use with a
coding agent. The generate/verify pipeline and the Monaco viewer are unchanged.

