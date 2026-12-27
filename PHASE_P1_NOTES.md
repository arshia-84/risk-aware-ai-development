# Phase P1 — Projects & Persistence hardening

Scope: stop re-analysis, cache handoff prompts, make every project surface read
persisted state, and give accounts a unique username.

## 1. Schema + migration

`prisma/schema.prisma` + `prisma/migrations/20261227000000_phase_p1_projects_persistence/migration.sql`:

| Model | Added | Notes |
| --- | --- | --- |
| `User` | `username String? @unique` | Nullable so pre-P1 rows stay valid; **required** by the signup schema. Seeded as `admin` / `reviewer`. |
| `Project` | `analysisStatus AnalysisStatus @default(PENDING)`, `analyzedAt DateTime?` | New enum `PENDING \| ANALYZED \| FAILED`. The migration backfills existing projects that already have `TaskComponent` rows to `ANALYZED` with `analyzedAt = updatedAt`. |
| `TaskComponent` | `handoffPrompt String?` (`Text`), `handoffGeneratedAt DateTime?` | One generated prompt per task, served from the column afterwards. |

Hand-authored SQL follows Prisma's conventions (this sandbox cannot download the
schema-engine binary — see `PHASE_6_NOTES.md` §5). `prisma generate` succeeds with
the documented stub engines:

```bash
PRISMA_SCHEMA_ENGINE_BINARY=/bin/true PRISMA_QUERY_ENGINE_LIBRARY=/bin/true npx prisma generate
npx prisma migrate deploy        # then verify on a throwaway Postgres
npx prisma migrate diff --from-local-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma --script   # expect empty output
```

## 2. No re-analysis

* `POST /api/projects/analyze` (and `/stream`) runs `guardAgainstReanalysis`
  **before** the pipeline:
  * an `ANALYZED` project → `409 { code: "ALREADY_ANALYZED", projectId, analysisStatus, analyzedAt }`;
  * `force: true` is honoured **only** for an `admin` actor (a developer's force
    attempt is still 409, flagged `forceRefused: "ADMIN_ONLY"`);
  * another user's project id → `404 PROJECT_NOT_FOUND` (ids stay unenumerable).
* A successful analysis stamps `analyzedAt` + `analysisStatus = ANALYZED` in both
  stores (Prisma project row / `.governance/projects.json`). A failed attempt
  stamps `FAILED` so the UI offers an explicit retry.
* UI: the mount-time analyze effect and the "preset click = analyze" behaviour in
  `RiskAwareDemo` are gone; Reset only clears the UI. Analysis starts exclusively
  from the `AnalyzeProjectButton` (dashboard rows, project detail, `/dashboard/new`
  drafts). When the project is analyzed the button is disabled and reads
  **“Analyzed on <date>”** (admins additionally get “Force re-analyze”).
* `/dashboard/new` is a read: it lists the user's unanalyzed drafts and already
  analyzed projects, and refreshing it never starts an analysis.

## 3. Cached handoff prompts

`GET /api/tasks/[id]/handoff`:

1. approval gate first (a HIGH task without an APPROVED ledger entry still 409s —
   a cached prompt can never bypass the gate);
2. if the task already carries `handoffPrompt` → returned with `cached: true`
   and **no AI call**;
3. otherwise the prompt is generated once, persisted
   (`TaskComponent.handoffPrompt` + `handoffGeneratedAt`, mirrored into the local
   registry) and returned with `cached: false, stored: true`;
4. `?regenerate=true` re-runs generation for an **admin only** (403 otherwise).

The project page renders the persisted prompt straight from the record, so
opening it performs no request at all.

## 4. Dashboard / project pages

* `/dashboard` — name, analysis status pill, analyzed date, task count, highest
  tier, review status, and the actions **Open**, **Delete**, **Analyze** (only
  while `PENDING`/`FAILED`).
* `/dashboard/projects/[id]` — saved tasks, approval state + gate actions, cached
  handoff prompts (`cached` badge), analysis status/date, and an **audit drawer**
  built from the server-verified chain report.
* `/demo` — redirects to `/dashboard/new`; the in-memory demo workspace is gone
  (the `/` workspace remains, with completely manual analysis).

## 5. Tests

| Requirement | Test |
| --- | --- |
| Second analyze → 409 | `tests/governance/reanalysisGuard.test.ts` (also SSE path, admin force, developer force refusal, cross-user 404) |
| Second handoff → cache, no AI | `tests/handoff/handoffCache.test.ts` (AI is switched off after the first call, so a cache miss would 503) |
| Refresh simulation never analyzes | `tests/components/NoAutoAnalysis.test.tsx` (workspace + `/dashboard/new` form) |
| Username uniqueness on signup | `tests/auth/signupRoute.test.ts`, `tests/auth/accounts.test.ts`, `tests/auth/prismaUserStore.test.ts` |

## 6. Verification

```
npx prisma generate      # with the stub-engine env vars documented above
npm run typecheck        # clean
npm run lint             # clean
npm test                 # 358 tests, 38 files, all passing
npm run build            # clean
npm run build:worker     # clean (OpenNext worker bundle written)
```
