# Deployment & Operations

Production topology: a **stateless Next.js web app**, a **durable Postgres**
for projects/tasks and the hash-chained audit ledger, and an **AI provider
key** (Kaya AI by default — an OpenAI-compatible gateway; plain OpenAI,
Gemini, and Anthropic also supported) — decomposition and handoff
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
                        │ PostgreSQL  │   │ Kaya AI (default, OpenAI-compat) / │
                        │  (projects, │   │  OpenAI / Gemini / Anthropic     │
                        │   tasks,    │   │  decomposition + handoff     │
                        │   ledger)   │   │  prompt generation           │
                        └─────────────┘   └──────────────────────────────┘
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
4. **AI key**: the default provider is **Kaya AI** (`AI_PROVIDER=kaya`) — set
   `OPENAI_API_KEY`, `OPENAI_BASE_URL=https://kayaai.ir/api` (default), and
   `OPENAI_MODEL=deepseek/deepseek-v4-flash` (default). To use a different
   provider, set `AI_PROVIDER=openai` (+ `OPENAI_API_KEY`), `AI_PROVIDER=gemini`
   (+ `GEMINI_API_KEY`) or `AI_PROVIDER=anthropic` (+ `ANTHROPIC_API_KEY`).
   Keep `ALLOW_MOCK_AI` unset — it is a test-only gate.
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
cp .env.example .env        # fill DATABASE_URL, domain, and OPENAI_API_KEY (Kaya AI default)
docker compose --profile full up --build -d
docker compose exec app npx prisma migrate deploy   # or run from the host once
```
Services: `postgres` (16), `redis` (7, optional rate-limit store), `app`
(Dockerfile `runner` target, port 3000, `/api/health` probe). The default
`docker compose up -d` without the profile starts only Postgres+Redis for
host-side `npm run dev`.

## Option C — Cloudflare Workers + Neon [current production deployment]

The Next.js app runs on **Cloudflare Workers** against **Neon PostgreSQL**,
deployed with the **[@opennextjs/cloudflare](https://opennext.js.org/cloudflare/get-started)**
(OpenNext) adapter instead of the deprecated `@cloudflare/next-on-pages`
Pages adapter. OpenNext converts the `next build` output into a Worker
(`.open-next/worker.js`, re-exported by the custom entry `cloudflare/worker.ts`
that `wrangler.jsonc` points `main` at) plus Workers Static Assets
(`.open-next/assets`, bound as `ASSETS`), and runs the app on the **Node.js runtime** that
Workers provides through the `nodejs_compat` compatibility flag — *not*
the Edge runtime. (Next.js middleware is still bundled separately and
runs on the Edge runtime, as before.) The Prisma client still has to be
Workers-compatible (see `lib/prisma.ts`), because `nodejs_compat` does
not conjure a filesystem or native binaries:

* `prisma/schema.prisma` uses the new `prisma-client` generator with
  `runtime = "cloudflare"`, `engineType = "client"` and
  `output = "../src/generated/prisma"` — the generated client is TypeScript in
  the repo (git-ignored, produced by `prisma generate`) and pure JavaScript at
  runtime (WASM query compiler), with no Rust engine binary. The default
  binary engine cannot run in Workers; that was the root cause of signup
  failing with "Account storage is unavailable" and login returning HTTP 500,
  compounded by Auth.js rejecting the forwarded host (`UntrustedHost`) when
  host trust was off in production.
* Application code imports the client from `@/generated/prisma/client`
  (`lib/prisma.ts` is the only construction site) — not from the legacy
  `@prisma/client` package, which no longer carries the generated types.
  The generated entry point loads the Query Compiler WASM with
  `fs.readFileSync(query_compiler_bg.wasm)`, which throws
  `[unenv] fs.readFileSync is not implemented yet!` on the first query in
  Workers (signup hit this), and Next's server build enables webpack's async
  WebAssembly support for the generated client's `?module` WASM import. This
  is Prisma's client-engine WASM runtime, compatible with the Neon driver
  adapter (unlike `/edge`, which does not accept driver adapters).
  `lib/prisma.ts` then uses Prisma's `configOverride` to provide its packaged
  JS glue and the compiled WASM module itself, so no filesystem loader is
  required. Unit coverage exercises the Worker `SELECT 1` probe with
  `fs.readFileSync` configured to throw, and the OpenNext bundle is audited for
  the generated Node fs-loader signatures. Keep the override.
* **The Query Compiler WASM must arrive pre-compiled from the Worker entry.**
  workerd refuses to *generate* Wasm code at request time: `new
  WebAssembly.Module(bytes)` (and `WebAssembly.compile`/`instantiate` on bytes)
  throws `CompileError: WebAssembly.Module(): Wasm code generation disallowed
  by embedder`. Compiling Prisma's embedded base64 copy inside the request — the
  previous `lib/prisma.ts` behavior — therefore killed every query, which is
  what made signup fail in production. `wrangler.jsonc` `main` is consequently
  the custom entry `cloudflare/worker.ts` (OpenNext's documented "custom
  worker" pattern): it statically imports
  `cloudflare/query_compiler_bg.postgresql.wasm`, so wrangler pre-compiles the
  module at deploy time, then publishes it as
  `globalThis.__PRISMA_QUERY_COMPILER_WASM__` before any request runs (OpenNext
  loads the Next.js server bundle lazily, inside the request handler). The
  entry re-exports `.open-next/worker.js` (and its Durable Object classes).
  The `.wasm` file is generated by `npm run prisma:wasm`
  (`scripts/generate-prisma-query-compiler-wasm.mjs`, run by
  `npm run build:worker`) by decoding the base64 module of the *installed*
  `@prisma/client`, so it can never drift from Prisma's JS glue; it is
  git-ignored. Wrangler's default `CompiledWasm` rule picks it up — do not add a
  custom `rules` entry, which would override that default. In Node (`next dev`,
  Docker, vitest, `prisma db seed`) neither the entry nor the `.wasm` file is
  used: `lib/prisma.ts` compiles the base64 copy in-process as before. If the
  module is ever missing under workerd, `lib/prisma.ts` fails with a message
  naming `cloudflare/worker.ts` instead of the raw `CompileError`.
* Prisma types (including the client constructor options) come from the
  generated client; `lib/prisma.ts` derives the options type with
  `ConstructorParameters<typeof PrismaClient>[0]`. Do not reintroduce
  `Prisma.PrismaClientOptions` from `@prisma/client` — that member no longer
  exists and fails the build.
* The one shared client (`lib/prisma.ts`) is the only `PrismaClient`
  construction site in the codebase; it uses `@prisma/adapter-neon` +
  `@neondatabase/serverless` with the **pooled** `DATABASE_URL`.
* Passwords use `bcryptjs` (pure JS) — existing bcrypt hashes, including the
  seeded ones, verify unchanged in the Workers runtime.
* Routes/pages deliberately do **not** declare the Edge runtime any more:
  OpenNext rejects/does not support Edge-runtime routes, so every route
  uses the default Node.js runtime under `nodejs_compat`. There are no
  static `node:` imports in Workers-reachable code: the local
  (no-database) fallback stores load `node:fs`/`node:path` lazily via
  `lib/nodeBuiltins.ts` (`process.getBuiltinModule`, Node ≥ 22.3 locally —
  `NODE_VERSION=22` provides a current 22.x) and degrade to in-memory
  stores in Workers, where there is no filesystem; production runs in
  Prisma mode. (`node:crypto` was replaced outright: `lib/crypto/sha256.ts`
  is byte-identical to node:crypto's SHA-256, verified in
  `tests/security/webCrypto.test.ts`, and `lib/crypto/randomHex.ts` uses
  the Web Crypto API.)

The deployment configuration lives in three repo files:

* `open-next.config.ts` — the OpenNext adapter config. The incremental
  cache is the static-assets cache (`static-assets-incremental-cache`):
  this app has no ISR/`revalidate`, so prerendered output is served from
  the `ASSETS` binding and no R2/KV bucket needs provisioning. If ISR is
  ever introduced, switch to the R2 incremental cache and add the
  `NEXT_INC_CACHE_R2_BUCKET` binding (see the comment in that file).
* `wrangler.jsonc` — the Worker definition: `main = "cloudflare/worker.ts"`
  (the custom entry that pre-compiles Prisma's Query Compiler WASM — see
  above; it re-exports the generated `.open-next/worker.js` handler),
  `assets.directory = ".open-next/assets"` (binding `ASSETS`),
  `compatibility_date = "2025-06-01"`,
  `compatibility_flags = ["nodejs_compat", "global_fetch_strictly_public"]`
  (the app only fetches public HTTPS endpoints — Neon, Google Gemini /
  OpenAI / Anthropic),
  a `WORKER_SELF_REFERENCE` service binding, and observability enabled.
  (The old Pages-era `wrangler.toml` / `pages_build_output_dir` is gone.)
* `package.json` scripts — `build:worker` and `deploy:worker` (below).
  `@opennextjs/cloudflare` and `wrangler` are devDependencies.

### Build & deploy commands (exact)

```bash
npx wrangler login                 # once, authenticate the Wrangler CLI
NEXT_PUBLIC_APP_URL=https://risk-aware-ai-development.<account>.workers.dev \
NEXTAUTH_URL=https://risk-aware-ai-development.<account>.workers.dev \
  npm run build:worker             # generates Prisma + the Worker's Query Compiler WASM, then runs OpenNext with the unsupported-Next opt-in
npm run deploy:worker              # = npx wrangler deploy
```

`npm run build:worker` = `prisma generate` → `npm run prisma:wasm` (decodes
Prisma's Query Compiler WASM to `cloudflare/query_compiler_bg.postgresql.wasm`,
git-ignored) → `opennextjs-cloudflare build` → `scripts/verify-prisma-worker-bundle.mjs`
(audit: no Node fs WASM loader, WASM runtime present, entry still imports the
pre-compiled module). `wrangler dev`/`wrangler deploy` bundle `cloudflare/worker.ts`
themselves, so the `.wasm` file must exist before either of them runs — after a
fresh clone run `npm run prisma:wasm` (or the full `build:worker`) once.
`npm run verify:worker-bundle` runs `wrangler deploy --dry-run --outdir
.wrangler/dry-run` to prove the deployable bundle contains the WASM as a
pre-compiled module without uploading anything (it prints the upload size; the
module itself is ~1.9 MiB uncompressed, ~0.7 MiB gzipped, which is the cost of
shipping Wasm to Workers at all).

`NEXT_PUBLIC_APP_URL` must be in the environment **at build time** —
Next.js inlines `NEXT_PUBLIC_*` values into the client bundle during
`next build`. To preview the exact Worker locally in `workerd` before
deploying, build first (`npm run build:worker`) and run `npx wrangler dev`.

| Setting | Value |
| --- | --- |
| Build command | `npm run build:worker` (Prisma generate, OpenNext build with the unsupported-Next opt-in, then Worker bundle audit) |
| Deploy command | `npm run deploy:worker` (= `npx wrangler deploy`) |
| Worker entry point / assets | `cloudflare/worker.ts` (bundled with the pre-compiled Query Compiler WASM; re-exports `.open-next/worker.js`) / `.open-next/assets` — both from `wrangler.jsonc` |
| Root directory | `/` (repo root) |
| Node.js version | 22 (set `NODE_VERSION=22` as a build env var) |

`prisma generate` MUST have run before the adapter build so the generated
client exists in `src/generated/prisma` (git-ignored — `npm run build:worker`
generates it first; `next build`/`tsc` alone fail on a fresh clone without it).
If you use Workers Builds (git integration) instead of deploying from your
machine, configure it with the same build and deploy commands above.

### Environment variables / secrets on Cloudflare Workers

Runtime values are **Worker secrets or vars**, never committed to
`wrangler.jsonc`. Set secrets with `npx wrangler secret put <NAME>` (or
the dashboard's *Settings → Variables and Secrets*); plain vars can go
under `vars` in `wrangler.jsonc` or the dashboard:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon **pooled** connection string (host contains `-pooler`) — secret |
| `NEXTAUTH_SECRET` | Long random secret (`openssl rand -base64 32`) — secret. (`AUTH_SECRET` is accepted as an alias.) |
| `NEXTAUTH_URL` | The Worker origin, e.g. `https://risk-aware-ai-development.<account>.workers.dev` (or your custom domain) — same value as `NEXT_PUBLIC_APP_URL`, and also present at **build** time (see above) |
| `NEXT_PUBLIC_APP_URL` | Same value as `NEXTAUTH_URL` — **build-time** variable (inlined by `next build`) |
| `AUTH_TRUST_HOST` | `true` — required so Auth.js trusts Cloudflare's forwarded Host header (otherwise every auth request 500s with `UntrustedHost`) |
| `OPENAI_API_KEY` | Kaya AI / OpenAI-compatible key — secret (required for the default `AI_PROVIDER=kaya`) |
| `OPENAI_BASE_URL` | Kaya AI gateway base URL — default `https://kayaai.ir/api` (do NOT append `/v1`) |
| `OPENAI_MODEL` | Optional; default `deepseek/deepseek-v4-flash` for Kaya, `gpt-4o-mini` for plain OpenAI |

Do **NOT** set `DIRECT_URL` on Cloudflare — it exists only for local
migrations. `RATE_LIMIT_TRUST_PROXY_HEADERS=true` is recommended on
Cloudflare (it overwrites `x-forwarded-for`); the Redis rate-limit store
needs ioredis (its `dns`/`net`/`tls` deps cannot run in workerd), so on
Workers the limiter falls back to per-isolate in-memory counters unless
you run the Node/Docker deployment (Option B).

### Migrations & seeding (run LOCALLY, against the direct connection)

Migrations must not run from Cloudflare Workers builds, and Prisma Migrate does
not work through Neon's transaction-mode pooler — so run them from your
machine with **both** strings in `.env` (see `.env.example`):

```bash
cp .env.example .env   # DATABASE_URL = pooled, DIRECT_URL = unpooled (no "-pooler")
npx prisma migrate deploy   # the Prisma CLI uses `directUrl` (DIRECT_URL) here
npm run prisma:seed         # seed the admin/reviewer accounts + sample projects
```

Dev seed accounts (created by `prisma/seed.ts`; passwords hashed with
bcryptjs, so they verify unchanged under `nodejs_compat`):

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
| `DIRECT_URL` | Local only | **Unpooled** Neon endpoint for `prisma migrate`/seed via `directUrl` in `prisma/schema.prisma`. Run migrations locally; never set on Cloudflare Workers. |
| `NEXT_PUBLIC_APP_URL` | ✅ | Production domain, e.g. `https://app.example.com`. Read via `lib/config/appUrl.ts`. |
| `NEXTAUTH_URL` | ✅ | Same value as `NEXT_PUBLIC_APP_URL`; Auth.js callback/redirect origin. |
| `NEXTAUTH_SECRET` (or `AUTH_SECRET`) | ✅ | Auth.js session signing secret (Phase 6). |
| `AUTH_TRUST_HOST` | ✅ (Cloudflare) | `true` so Auth.js trusts the forwarded Host header behind Cloudflare's proxy; otherwise auth routes fail with 500 `UntrustedHost`. |
| `AI_PROVIDER` | Optional | `kaya` (default), `openai`, `gemini`, or `anthropic`. Unset → auto-select: the kaya/openai OpenAI-compatible path if `OPENAI_API_KEY` is set, otherwise `gemini` if `GEMINI_API_KEY` is set, otherwise `anthropic`. An explicit provider always wins (no silent fallback). |
| `OPENAI_API_KEY` | ✅ (kaya/openai) | Kaya AI / OpenAI-compatible key for analyze + handoff generation (Bearer auth). Missing/placeholder → `503 AI_NOT_CONFIGURED`, health `degraded`. |
| `OPENAI_BASE_URL` | Optional | Kaya AI gateway base URL — default `https://kayaai.ir/api` (do NOT append `/v1`; `${baseURL}/chat/completions` is called). |
| `OPENAI_MODEL` | Optional | Default `deepseek/deepseek-v4-flash` for Kaya, `gpt-4o-mini` for plain OpenAI. |
| `GEMINI_API_KEY` | Only if `AI_PROVIDER=gemini` | Google Gemini key for analyze + handoff generation. Missing/placeholder → `503 AI_NOT_CONFIGURED`, health `degraded`. |
| `GEMINI_MODEL` | Optional | Default `gemini-4-hydrogen`. |
| `GEMINI_BASE_URL` | Optional | Default `https://generativelanguage.googleapis.com/v1beta/interactions` (Interactions API). |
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
- Cloudflare Workers: `npx wrangler rollback` rolls back to the previous
  Worker version, or rebuild + redeploy the previous commit with
  `npm run build:worker && npm run deploy:worker`.
- Schema: migrations are additive by policy; roll forward with a new fix-up
  migration rather than `migrate reset` (the audit ledger must never be
  wiped to roll back code).
