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

## Option C — Cloudflare Pages + Neon [current production deployment]

The Next.js app runs on **Cloudflare Pages** (Edge/Workers runtime) against
**Neon PostgreSQL**. This only works because the Prisma client is
Edge-compatible (see `lib/prisma.ts`):

* `prisma/schema.prisma` sets `engineType = "client"` — the generated client
  is pure JavaScript (WASM query compiler), no Rust engine binary. The default
  binary engine cannot run on Cloudflare's runtime; that was the root cause of
  signup failing with "Account storage is unavailable" and login returning
  HTTP 500, compounded by Auth.js rejecting the forwarded host
  (`UntrustedHost`) when host trust was off in production.
* The one shared client (`lib/prisma.ts`) is the only `PrismaClient`
  construction site in the codebase; it uses `@prisma/adapter-neon` +
  `@neondatabase/serverless` with the **pooled** `DATABASE_URL`.
* Passwords use `bcryptjs` (pure JS) — existing bcrypt hashes, including the
  seeded ones, verify unchanged on the Edge runtime.
* `wrangler.toml` (repo root) carries
  `compatibility_flags = ["nodejs_compat"]` and
  `pages_build_output_dir = ".vercel/output/static"`. Every non-static
  route/page exports `runtime = "edge"` — the `@cloudflare/next-on-pages`
  adapter refuses to build any route that is not explicitly on the Edge
  runtime (plain `next build`/Docker serve the same routes through Next's
  Edge runtime in-process). There are no static `node:` imports left in
  Edge-reachable code: the local (no-database) fallback stores load
  `node:fs`/`node:path` lazily via `lib/nodeBuiltins.ts`
  (`process.getBuiltinModule`, Node ≥ 22.3 locally — `NODE_VERSION=22`
  provides a current 22.x) and degrade to in-memory/no-op on Edge, where
  there is no filesystem; production runs in Prisma mode. (`node:crypto`
  was replaced outright: `lib/crypto/sha256.ts` is byte-identical to
  node:crypto's SHA-256, verified in `tests/security/webCrypto.test.ts`,
  and `lib/crypto/randomHex.ts` uses the Web Crypto API.)

### Cloudflare Pages settings (exact)

| Setting | Value |
| --- | --- |
| Framework preset | Next.js |
| Build command | `npm run build:cloudflare` (= `npx prisma generate && npx @cloudflare/next-on-pages`) |
| Build output directory | `.vercel/output/static` |
| Root directory | `/` (repo root) |
| Node.js version | 22 (set `NODE_VERSION=22` as a build env var) |

`prisma generate` MUST run before the adapter build so the generated client
exists in `node_modules`; it needs no engine downloads (client engine — pure
JS/WASM). To deploy from your machine instead of the git integration:

```bash
npx prisma generate
npx @cloudflare/next-on-pages   # writes .vercel/output/static
npx wrangler pages deploy .vercel/output/static --project-name=risk-aware-ai-development
```

### Environment variables on Cloudflare Pages

Set under *Settings → Environment variables* (Production; mark secrets as
encrypted), or with `wrangler pages secret put <NAME>`:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon **pooled** connection string (host contains `-pooler`) — secret |
| `NEXTAUTH_SECRET` | Long random secret (`openssl rand -base64 32`) — secret. (`AUTH_SECRET` is accepted as an alias.) |
| `NEXTAUTH_URL` | The Pages origin, e.g. `https://risk-aware-ai-development.pages.dev` — same value as `NEXT_PUBLIC_APP_URL` |
| `NEXT_PUBLIC_APP_URL` | Same value as `NEXTAUTH_URL` |
| `AUTH_TRUST_HOST` | `true` — required so Auth.js trusts Cloudflare's forwarded Host header (otherwise every auth request 500s with `UntrustedHost`) |
| `OPENAI_API_KEY` | OpenAI key — secret |
| `OPENAI_MODEL` | Optional; default `gpt-4o-mini` |

Do **NOT** set `DIRECT_URL` on Cloudflare — it exists only for local
migrations. `RATE_LIMIT_TRUST_PROXY_HEADERS=true` is recommended on
Cloudflare (it overwrites `x-forwarded-for`); the Redis rate-limit store
needs ioredis (Node runtime), so on Edge the limiter falls back to per-isolate
in-memory counters unless you run the Node/Docker deployment (Option B).

### Migrations & seeding (run LOCALLY, against the direct connection)

Migrations must not run from Cloudflare Pages builds, and Prisma Migrate does
not work through Neon's transaction-mode pooler — so run them from your
machine with **both** strings in `.env` (see `.env.example`):

```bash
cp .env.example .env   # DATABASE_URL = pooled, DIRECT_URL = unpooled (no "-pooler")
npx prisma migrate deploy   # the Prisma CLI uses `directUrl` (DIRECT_URL) here
npm run prisma:seed         # seed the admin/reviewer accounts + sample projects
```

Dev seed accounts (created by `prisma/seed.ts`; passwords hashed with
bcryptjs, so they verify unchanged on Edge):

| Email | Password (DEV ONLY) | Role |
| --- | --- | --- |
| `admin@example.com` | `Admin-dev-2026!` | admin |
| `reviewer@example.com` | `Reviewer-dev-2026!` | security_reviewer |

In production the seed refuses to run unless `SEED_ADMIN_PASSWORD` and
`SEED_REVIEWER_PASSWORD` (≥ 12 characters) are set in the local `.env` — the
dev defaults above are never used when `NODE_ENV=production` (see
`prisma/seed.ts`). Rotate any seeded password after first sign-in; regular
users self-register at `/signup` (role `developer`).

## Environment matrix

| Variable | Required in prod | Purpose / fallback when unset |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Prisma/Postgres at runtime — the **pooled** Neon endpoint in production (host contains `-pooler`), used via the Neon driver adapter (`lib/prisma.ts`). Unset/unreachable → local JSON audit ledger fallback (reported via `/api/health` + audit `store`). |
| `DIRECT_URL` | Local only | **Unpooled** Neon endpoint for `prisma migrate`/seed via `directUrl` in `prisma/schema.prisma`. Run migrations locally; never set on Cloudflare Pages. |
| `NEXT_PUBLIC_APP_URL` | ✅ | Production domain, e.g. `https://app.example.com`. Read via `lib/config/appUrl.ts`. |
| `NEXTAUTH_URL` | ✅ | Same value as `NEXT_PUBLIC_APP_URL`; Auth.js callback/redirect origin. |
| `NEXTAUTH_SECRET` (or `AUTH_SECRET`) | ✅ | Auth.js session signing secret (Phase 6). |
| `AUTH_TRUST_HOST` | ✅ (Cloudflare) | `true` so Auth.js trusts the forwarded Host header behind Cloudflare's proxy; otherwise auth routes fail with 500 `UntrustedHost`. |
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
