# Deployment & Operations

Production topology: a **stateless Next.js web app**, a **durable Postgres**
for projects/tasks and the hash-chained audit ledger, and an **AI provider
key** (OpenAI by default, Anthropic optional) — decomposition and handoff
prompts are LLM-generated, and without a key the app reports `degraded` and
analyze/handoff fail with `503 AI_NOT_CONFIGURED`. Redis is optional (shared
rate-limit counters only). There is no worker process and no code-generation
pipeline any more: the output artifact is the governance-signed handoff
prompt. Do not deploy the local fallbacks (JSON file ledger, in-memory
registries/rate limits) as the record of truth.

```
                        ┌─────────────────────────────────────────────┐
 browser ──HTTPS──▶   │ Web app (Next.js standalone, port 3000)     │
                        │  /            workspace UI                  │
                        │  /api/projects/analyze (+/stream SSE)       │
                        │  /api/tasks/[id]/approve|reject|handoff     │
                        │  /api/projects/[id]/audit                   │
                        │  /api/health                                │
                        └──────┬──────────────────┬───────────────────┘
                               │ Prisma            │ HTTPS (LLM API)
                               ▼                   ▼
                        ┌─────────────┐   ┌──────────────────────────────┐
                        │ PostgreSQL  │   │ OpenAI / Anthropic           │
                        │  (projects, │   │  decomposition + handoff     │
                        │   tasks,    │   │  prompt generation           │
                        │   ledger)   │   └──────────────────────────────┘
                        └─────────────┘
```

## Option A — Vercel (web) + managed Postgres [recommended]

1. **Postgres**: create a managed Postgres (Railway Postgres, Neon, Supabase, …).
   Copy its connection string into `DATABASE_URL`.
2. **Database schema** (once, from this repo with the prod `DATABASE_URL`):
   ```bash
   npx prisma migrate deploy   # applies prisma/migrations/20261224000000_init
   npm run prisma:seed         # admin@example.com + reviewer@example.com + sample project
   ```
   > Caveat: the baseline migration was hand-authored in a sandbox without
   > Prisma engine access. On first contact with a real database run
   > `npx prisma migrate diff --from-local-migrations --to-schema-datamodel prisma/schema.prisma`
   > — it must print `No difference detected`. See `PHASE_5_NOTES.md`.
3. **Domain + auth**: set `NEXT_PUBLIC_APP_URL` and `NEXTAUTH_URL` to the same
   public origin (e.g. `https://app.example.com`) — see "Configure your
   domain" in `README.md`. Auth callbacks use `NEXTAUTH_URL`; app redirects
   and metadata use `NEXT_PUBLIC_APP_URL`.
4. **AI key**: set `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`), or switch
   with `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`. Keep `ALLOW_MOCK_AI`
   unset — it is a test-only gate.
5. **Web app on Vercel**: import the repo; framework preset *Next.js*; set the
   env vars from the matrix below. Vercel builds with `output: "standalone"`
   harmlessly ignored. Set `RATE_LIMIT_TRUST_PROXY_HEADERS=true` (Vercel
   overwrites `x-forwarded-for`); add `RATE_LIMIT_STORE=redis` + `REDIS_URL`
   if you run multiple instances.
6. **Point the platform health check** at `GET /api/health`; alert on
   sustained `status: "degraded"` (see Monitoring).

### Authentication (Phase 6)

Governance endpoints resolve the caller from the Auth.js session cookie. Production
requires `NEXTAUTH_SECRET` (or `AUTH_SECRET`) and `NEXTAUTH_URL`; without the secret
governance endpoints fail closed with 501. The `x-actor-*` header fallback is
dev-only: it is ignored when `NODE_ENV=production`. See `PHASE_6_NOTES.md` for setup,
migrations, and the dev seed accounts (whose passwords must not be used in production).

## Option B — Single host / Docker Compose (`full` profile)

```bash
cp .env.example .env        # fill DATABASE_URL, domain, and OPENAI_API_KEY
docker compose --profile full up --build -d
docker compose exec app npx prisma migrate deploy   # or run from the host once
```
Services: `postgres` (16), `redis` (7, optional rate-limit store), `app`
(Dockerfile `runner` target, port 3000, `/api/health` probe). The default
`docker compose up -d` without the profile starts only Postgres+Redis for
host-side `npm run dev`.

## Environment matrix

| Variable | Required in prod | Purpose / fallback when unset |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Prisma/Postgres. Unset/unreachable → local JSON audit ledger fallback (reported via `/api/health` + audit `store`). |
| `NEXT_PUBLIC_APP_URL` | ✅ | Production domain, e.g. `https://app.example.com`. Read via `lib/config/appUrl.ts`. |
| `NEXTAUTH_URL` | ✅ | Same value as `NEXT_PUBLIC_APP_URL`; Auth.js callback/redirect origin. |
| `NEXTAUTH_SECRET` (or `AUTH_SECRET`) | ✅ | Auth.js session signing secret (Phase 6). |
| `AI_PROVIDER` | Optional | `openai` (default) or `anthropic`. |
| `OPENAI_API_KEY` | ✅ (openai) | Analyze + handoff generation. Missing/placeholder → `503 AI_NOT_CONFIGURED`, health `degraded`. |
| `OPENAI_MODEL` | Optional | Default `gpt-4o-mini`. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Only if `AI_PROVIDER=anthropic` | Default model `claude-sonnet-4-5`. |
| `ALLOW_MOCK_AI` | Must be unset | Test-only deterministic mock; honoured only with `NODE_ENV=test`. |
| `REDIS_URL` + `RATE_LIMIT_STORE` | Optional | Shared rate-limit counters (`RATE_LIMIT_STORE=redis`). Unset → per-instance in-memory counters. |
| `ALLOW_DEV_IMPERSONATION` | Must be unset in prod | Dev-only header fallback; ignored when `NODE_ENV=production`. |
| `GOVERNANCE_AUDIT_STORE`, `GOVERNANCE_AUDIT_LEDGER_PATH`, `GOVERNANCE_PROJECTS_PATH`, `GOVERNANCE_ANALYZED_TASKS_PATH` | Fallback only | Used only when Prisma is unreachable. |

Full annotated template: [`.env.example`](.env.example).

## Monitoring & telemetry notes

- **Health**: `GET /api/health` (no auth, no secrets) returns
  `{ status: "ok" | "degraded", uptimeSeconds, version, checks: { database,
  persistence, redis, rateLimit, ai } }`. `degraded` means you are running on
  a fallback store, Redis is erroring, **or no AI key is configured**
  (`checks.ai.configured: false`). Page on `degraded` persisting >5 min.
- **Audit integrity**: alert if any compliance export reports
  `chain.verified: false` — GET `/api/projects/[id]/audit` includes the
  SHA-256 chain verification; a break there is a security incident, not a bug.
- **Logs**: structured JSON-ish lines are emitted for rate-limit Redis
  fallbacks (`[rate-limit] … falling back`) and 500s (`[api] … failed`).
  Ship stdout to your platform log drain; grep those prefixes.
- **Suggested additions** (not bundled): Sentry/OpenTelemetry around the API
  routes, uptime checks on `/api/health`, and a daily audit-chain verification
  cron hitting the audit export for each active project.

## Rollback

- Web: redeploy the previous Vercel deployment / previous image tag.
- Schema: migrations are additive by policy; roll forward with a new fix-up
  migration rather than `migrate reset` (the audit ledger must never be
  wiped to roll back code).
