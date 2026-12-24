# Deployment & Operations (Phase 5)

Realistic production topology for this codebase today: a **stateless Next.js
web app**, a **durable Postgres** for the hash-chained audit ledger, **Redis**
for the BullMQ worker queue + trusted autonomy state, and a **separate worker
process** consuming that queue. Do not deploy the local fallbacks (JSON file
ledger, in-memory registries/rate limits) as the record of truth.

```
                        ┌─────────────────────────────────────────────┐
 browser ──HTTPS──▶   │ Web app (Next.js standalone, port 3000)     │
                        │  /            demo workspace UI             │
                        │  /api/projects/analyze (+/stream SSE)       │
                        │  /api/tasks/[id]/approve|reject|execute     │
                        │  /api/projects/[id]/audit                   │
                        │  /api/vcs/status, /api/vcs/pull-request     │
                        │  /api/health                                │
                        └──────┬──────────────────┬───────────────────┘
                               │ Prisma            │ BullMQ enqueue
                               ▼                   ▼
                        ┌─────────────┐   ┌──────────────────────────────┐
                        │ PostgreSQL  │   │ Redis                        │
                        │  (audit     │   │  queues + task state +       │
                        │   ledger)   │   │  shared rate-limit counters  │
                        └─────────────┘   └──────────────▲───────────────┘
                                                         │ consume
                        ┌────────────────────────────────┴──────────────┐
                        │ Worker (tsx src/workers/devWorker.ts)         │
                        │  code gen -> Tree-sitter/Semgrep -> Docker    │
                        │  sandbox tests; reports SKIPPED, never PASS   │
                        └───────────────────────────────────────────────┘
```

## Option A — Vercel (web) + Railway/Fly/Render (worker, Postgres, Redis) [recommended]

1. **Postgres**: create a managed Postgres (Railway Postgres, Neon, Supabase, …).
   Copy its connection string into `DATABASE_URL` everywhere below.
2. **Redis**: create a managed Redis (Railway Redis, Upstash, …) → `REDIS_URL`.
3. **Database schema** (once, from this repo with the prod `DATABASE_URL`):
   ```bash
   npx prisma migrate deploy   # applies prisma/migrations/20261224000000_init
   npm run prisma:seed         # admin@example.com + reviewer@example.com + sample project
   ```
   > Phase 5 caveat: the baseline migration was hand-authored in a sandbox
   > without Prisma engine access. On first contact with a real database run
   > `npx prisma migrate diff --from-local-migrations --to-schema-datamodel prisma/schema.prisma`
   > — it must print `No difference detected`. See `PHASE_5_NOTES.md`.
4. **Web app on Vercel**: import the repo; framework preset *Next.js*; set the
   env vars from the matrix below. Vercel builds with `output: "standalone"`
   harmlessly ignored. Set `RATE_LIMIT_TRUST_PROXY_HEADERS=true` (Vercel
   overwrites `x-forwarded-for`) and `RATE_LIMIT_STORE=redis`.
5. **Worker on Railway/Fly/Render**: build the `worker` Dockerfile target
   (or run `npx tsx src/workers/devWorker.ts` with the repo checked out and
   `npm install --legacy-peer-deps` done). Same `DATABASE_URL`/`REDIS_URL`.
   Scale worker replicas freely — BullMQ handles competing consumers.
6. **GitHub App/token**: create a fine-grained PAT (or GitHub App installation
   token) with `contents:write` + `pull-requests:write` on target repos →
   `GITHUB_TOKEN`; set `GITHUB_REPO=owner/repo` for the default target.
7. **Point the platform health check** at `GET /api/health`; alert on
   sustained `status: "degraded"` (see Monitoring).

### ⛔ Production gate: authentication is not wired yet

Governance endpoints currently resolve the caller from `x-actor-*` headers
(the Phase 3 shim) and **fail closed with 501 in production** unless
`GOVERNANCE_TRUST_ACTOR_HEADERS=true`. Shipping with that flag `true` means
anyone who can reach the API can claim a reviewer role — acceptable only on
a private demo network. Before a public launch, complete the NextAuth work
itemised in `PHASE_5_NOTES.md` ("Closing the authN gap") and set the flag to
`false`/unset. Everything else in this document assumes that step is done.

## Option B — Single host / Docker Compose (`full` profile)

```bash
cp .env.example .env        # fill DATABASE_URL etc. for localhost compose names
docker compose --profile full up --build -d
docker compose exec app npx prisma migrate deploy   # or run from the host once
```
Services: `postgres` (16), `redis` (7), `app` (Dockerfile `runner` target,
port 3000, `/api/health` probe), `worker` (Dockerfile `worker` target).
The default `docker compose up -d` without the profile starts only
Postgres+Redis for host-side `npm run dev` — unchanged from earlier phases.

## Environment matrix

| Variable | Required in prod | Purpose / fallback when unset |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Prisma/Postgres. Unset/unreachable → local JSON audit ledger fallback (reported via `/api/health` + audit `store`). |
| `REDIS_URL` | ✅ | BullMQ queue + trusted state + shared rate limits. Unreachable → approvals still record, side effects reported as not-queued. |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL` | ✅ (post-authN) | Session signing/callbacks once NextAuth is wired. |
| `GITHUB_TOKEN` | Only for live PRs | Placeholder/unset → explicit `GITHUB_TOKEN_MISSING` (graceful). |
| `GITHUB_REPO` | Optional | Default PR target `owner/repo`. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Optional | Unset/placeholder → deterministic offline risk decomposition + codegen. |
| `GOVERNANCE_TRUST_ACTOR_HEADERS` | Must be **false/unset** in prod | `true` = demo header-trust shim (see gate above). |
| `GOVERNANCE_ENQUEUE` | Optional (`auto`) | Post-approval queue side effects: `auto`/`true`/`false`. |
| `GOVERNANCE_AUDIT_STORE`, `GOVERNANCE_AUDIT_LEDGER_PATH` | Fallback only |_used only when Prisma is unreachable. |
| `SANDBOX_MODE`, `SANDBOX_DOCKER_IMAGE`, `SANDBOX_NODE_MODULES`, `SEMGREP_ENABLED` | Optional | Sandbox verification behaviour; worker reports `SKIPPED` honestly. |
| `RATE_LIMIT_*` | Recommended | `RATE_LIMIT_STORE=redis` + `RATE_LIMIT_TRUST_PROXY_HEADERS=true` behind your platform proxy. Per-bucket limits are documented in `.env.example`. |
| `NODE_ENV`, `PORT` | Platform-set | Standalone server listens on `PORT` (default 3000), `0.0.0.0`. |

Full annotated template: [`.env.example`](.env.example).

## Monitoring & telemetry notes

- **Health**: `GET /api/health` (no auth, no secrets) returns
  `{ status: "ok" | "degraded", uptimeSeconds, version, checks: { database,
  persistence, redis, rateLimit, vcs, sandbox } }`. Use it as the liveness
  probe; page on `degraded` persisting >5 min (it means you are running on a
  fallback store or Redis is down).
- **Audit integrity**: alert if any compliance export reports
  `chain.verified: false` — GET `/api/projects/[id]/audit` includes the
  SHA-256 chain verification; a break there is a security incident, not a bug.
- **Logs**: structured JSON-ish lines are emitted for rate-limit Redis
  fallbacks (`[rate-limit] … falling back`) and 500s (`[api] … failed`).
  Ship stdout to your platform log drain; grep those prefixes.
- **Queue**: monitor BullMQ queue depth / failed jobs in Redis
  (`development` queue); a growing backlog with a healthy worker usually
  means the Docker sandbox image is being pulled/started slowly.
- **Suggested additions** (not bundled): Sentry/OpenTelemetry around the API
  routes, uptime checks on `/api/health`, and a daily audit-chain verification
  cron hitting the audit export for each active project.

## Rollback

- Web: redeploy the previous Vercel deployment / previous image tag.
- Schema: migrations are additive by policy; roll forward with a new fix-up
  migration rather than `migrate reset` (the audit ledger must never be
  wiped to roll back code).
- Worker: stop the old worker only after the new one is consuming; in-flight
  BullMQ jobs survive in Redis across deploys.
