# Phase 7 — Dashboard & Project Persistence

Phase 7 closes the Phase 6 follow-up gap: analyzed projects are now **owned,
listed, and durable**. Every analysis persists a `Project` with its
`TaskComponent` rows under the signed-in user, the dashboard shows them, and
the root cause of the recurring `TASK_NOT_FOUND` errors is fixed in the
persistence layer (see §3). The handoff prompt remains the only artifact the
project detail page produces — there is intentionally **no code
preview/viewer** there.

---

## 1. What shipped

| Area | Change |
| --- | --- |
| Prisma schema | `Project` slimmed to `id, ownerId, name, description, createdAt, updatedAt`; `TaskComponent.projectId` made the ownership link; `ApprovalAuditLog` gains `projectId` + `actorUserId`. Migration `20261226000000_phase7_dashboard_persistence`. |
| Seed | One demo `Project` per seeded user (admin + security reviewer), each with LOW/MEDIUM/HIGH `TaskComponent`s, so `/dashboard` is not empty on first run. |
| Persistence | `lib/governance/persistAnalysis.ts` rewritten: database mode is owner-tied and **fails loudly**; local mode persists to `.governance/analyzed-tasks.json` + `.governance/projects.json` and hydrates at startup. |
| Project repository | New `lib/governance/projects.ts` — Prisma-backed (owner-scoped queries, local fallback) and local (file/memory) implementations behind one interface, wired into the governance runtime (`runtime.projects`, optional for test doubles). |
| `findTask` fallback | Prisma-mode lookups that miss in the database now check the local registry/demo catalog (with a warning) before returning `null`. |
| Dashboard | `/dashboard` (owner project list), `/dashboard/new` (analysis flow → redirect to the project), `/dashboard/projects/[id]` (tasks, approvals, audit summary, handoff prompts). Header gains Dashboard/New analysis; `/demo` remains as the full-workspace alias. |
| API | `GET /api/projects`, `GET|DELETE /api/projects/[id]`; audit export scoped to the project owner (reviewer/admin retain their export role). |
| Audit rows | Approvals now write real `projectId` + `actorUserId` columns in Prisma mode (previously both lived only inside the `riskSnapshot` JSON). |

`00_MASTER_BUILD_PROMPT.md` and `01`–`06_*.md` were not modified.

---

## 2. Persistence model

There are exactly two modes, selected by `DATABASE_URL`:

### Database mode (`DATABASE_URL` set)

- `POST /api/projects/analyze` **must** persist a `Project` row
  (`ownerId` = the logged-in user's id) plus one `TaskComponent` row per
  analyzed component, in PostgreSQL via Prisma.
- Failure is loud and structured, never a silent fallback:
  - no signed-in owner → `401` `{ code: "AUTH_REQUIRED" }`;
  - `DATABASE_URL` set but PostgreSQL/Prisma unreachable → `500`
    `{ code: "PERSISTENCE_FAILED" }` (the runtime probe already falls back
    to a local runtime for *reads*, but analyze refuses to pretend a local
    write was a database write);
  - database write error → `500` `{ code: "PERSISTENCE_FAILED", detail }`.
- After a successful database write, tasks are **also mirrored** into the
  local registry (best-effort, warned on failure). This mirror is only a
  defensive fallback copy for `findTask`; it is written only *after* the
  authoritative write succeeds, so it can never mask a database failure.
- Approvals append `ApprovalAuditLog` rows with the acting `User` in
  `actorUserId` and the task's project in `projectId` (both real columns,
  covered by the hash snapshot as before).

### Local mode (no `DATABASE_URL`)

- Analyses register tasks in `.governance/analyzed-tasks.json` and project
  metadata in `.governance/projects.json` (both next to the audit ledger;
  override with `GOVERNANCE_ANALYZED_TASKS_PATH` / `GOVERNANCE_PROJECTS_PATH`;
  `GOVERNANCE_AUDIT_STORE=memory` keeps everything in-process for tests).
- The registry is **hydrated from disk at startup**
  (`loadAnalyzedTasksFromDisk`, called by `createGovernanceRuntime` in both
  modes) and lazily on first lookup, so restarts keep every analyzed task.
- Decision status writes (`approve`/`reject`) update the persisted task
  status too, not only the audit ledger.
- Projects that exist only as registry tasks (pre-Phase-7 files without
  `projects.json`) are synthesized on read.

| Concern | Database mode | Local mode |
| --- | --- | --- |
| Project owner | `Project.ownerId` (FK → `User`) | `ownerId`/`ownerEmail` in `projects.json` |
| Tasks | `TaskComponent` rows | analyzed-task registry (JSON file) |
| Approvals | `ApprovalAuditLog` rows (PostgreSQL) | JSON audit ledger (`.governance/audit-ledger.json`) |
| Analyze failure behaviour | 401/500, no fallback | n/a (local write is the persistence) |
| Survives restart | yes | yes (files rehydrated at startup) |

> Auth note (unchanged from Phase 6): sign-in/sign-up still require a
> database (`User` table); there is deliberately no file fallback for
> password hashes. Local mode therefore covers the governance/demo flows and
> the test suite, while a real signed-in dashboard session comes from the
> database-backed Auth.js setup.

---

## 3. How the `TASK_NOT_FOUND` bug was fixed

The bug had three compounding causes; all three are fixed:

1. **The database write always failed, silently.** The old persistence
   bridge upserted `Project` with `ownerId: "system-owner"`, which violates
   the `Project.ownerId → User.id` foreign key. The exception was caught and
   swallowed, analysis returned 200 from the in-memory registry, and every
   later Prisma-mode `findTask` missed in the database →
   `404 TASK_NOT_FOUND` on handoff/approve.
   **Fix:** database-mode analyze resolves the signed-in owner
   (`resolveActor`) and persists under that user's real id; any failure
   throws `PersistenceError` and fails the request (401/500 above). There
   is no catch-and-fallback path in database mode.

2. **Restarts lost local tasks.** In no-DB mode the analyzed-task registry
   was only repopulated opportunistically; after a restart (or a cleared
   in-memory map) lookups missed tasks that were safe on disk.
   **Fix:** `loadAnalyzedTasksFromDisk()` is called at runtime startup (both
   modes) and on first lookup; decision status changes are persisted back
   to the same JSON file.

3. **Store switches produced spurious 404s.** A task analyzed while the
   database was down exists only locally; once Prisma mode became active,
   `findTask` looked only in PostgreSQL.
   **Fix (defensive path):** Prisma-mode `findTask` checks the local
   registry/demo catalog after a database miss (or database error), logs a
   warning naming the fallback, and only then returns `null`. The same
   fallback exists in the project repository (`getById`/`listForUser` merge
   database and local results, database winning per project).

A related collision was also fixed: pipeline component ids are
deterministic (`stableId(prompt, title)`), so analyzing the same prompt for
two projects/users collided on the task primary key and silently *moved*
tasks between projects. Component ids are now suffixed with the per-request
id at the persistence boundary (`withPersistedIds` in
`lib/risk/analyzeEndpoint.ts`); the pure pipeline stays deterministic, and
the analyze response carries the persisted ids clients use for
approve/handoff/execute.

Regression coverage: `tests/governance/projectPersistence.test.ts`
(restart case (a), DB-down→DB-up case (b), loud-failure cases, audit-row
columns) and `tests/api/projectsRoute.test.ts` (listing scoping, handoff
gating from analyzed projects, audit export scoping).

---

## 4. Schema & migration

`prisma/schema.prisma` (Phase 7):

- **Project**: `id, name, description?, ownerId → User, createdAt,
  updatedAt`, relation to `TaskComponent[]` and `ApprovalAuditLog[]`.
  Dropped unused Phase 0 fields `repoUrl`, `overallRiskScore`, `status`
  (overall score and display status are derived from components at read
  time in `lib/governance/projects.ts`).
- **TaskComponent**: unchanged columns; `projectId` (FK, cascade delete)
  is now the authoritative ownership link used by every dashboard query.
- **ApprovalAuditLog**: `actorId` renamed to **`actorUserId`** (FK →
  `User`, relation name `Approver` kept) and a new nullable **`projectId`**
  (FK → `Project`, cascade). Nullable because pre-Phase-7 rows only carried
  the project inside `riskSnapshot`, and because a decision for a
  fallback-only task may have no `Project` row to link to; reads prefer the
  column and fall back to the snapshot/task relation.

Migration `prisma/migrations/20261226000000_phase7_dashboard_persistence/migration.sql`
(additive backfill: existing audit rows get `projectId` from
`riskSnapshot ->> 'projectId'` when that project exists).

Apply & seed:

```bash
npx prisma generate
npx prisma migrate deploy      # or: npx prisma migrate dev
npx prisma db seed             # admin + reviewer accounts + one demo project each
```

In this sandbox the Prisma engine CDN is unreachable (see
`PHASE_6_NOTES.md` §5), so the migration was hand-authored following
Prisma's generated-SQL conventions — `prisma validate` and
`prisma generate` pass (with stub engine env vars), but **`migrate deploy`
has not been executed against a live PostgreSQL here**. Before production
use, run the drift check on a throwaway database:

```bash
npx prisma migrate diff --from-local-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma --script   # expect: no output
```

---

## 5. Dashboard & API surface

Pages (all behind the Phase 6 session middleware; blue/cyan + red theme to
match the existing UI):

- `/dashboard` — the current user's projects: name, description, task
  count, highest risk tier (badge + score), last analyzed, derived status.
  Actions: **New analysis**, **Open project**, **Delete project**.
- `/dashboard/new` — project name + prompt form reusing the existing
  analyze endpoint (`analyzeProjectStream`, SSE with JSON fallback). The
  server persists the result as a new project owned by the signed-in user;
  the form redirects to `/dashboard/projects/[id]`.
- `/dashboard/projects/[id]` — project header (counts, highest tier,
  timestamps), per-task cards (risk badge/score, the five dimensions,
  why-risky / what-could-go-wrong, required controls), **approval actions**
  for MEDIUM/HIGH tasks (security_reviewer/admin only, mitigation
  checkboxes + rationale, server re-checks everything), the **Handoff
  Prompt** section per task (Copy + Download `.md`; LOW/MEDIUM immediately,
  HIGH after approval — enforced server-side at
  `GET /api/tasks/[id]/handoff`), and an **audit chain summary** (verified
  badge, checked count, head hash, recent decisions, CSV/JSON export
  links). No code viewer.
- `/demo` — unchanged full workspace (alias for the analyze flow); header
  nav is now Dashboard · New analysis · Demo · email + role · Logout.

API additions/changes:

- `GET /api/projects` — owner-scoped list (each project serialized with its
  tasks and ledger-derived approval states).
- `GET /api/projects/[id]` — owner or security_reviewer/admin may read;
  other developers get `404 PROJECT_NOT_FOUND`.
- `DELETE /api/projects/[id]` — owner (or admin) only; cascades in Prisma
  mode, removes metadata + registry tasks in local mode.
- `GET /api/projects/[id]/audit` — reads the runtime's correct store,
  returns chain verification for the project slice, and is **scoped**: a
  developer may export only their own project's trail; security
  reviewers/admins keep the cross-project export role (they are the ones
  who must run the approval gate). Legacy projects without an owner record
  fall back to the role check alone, preserving Phase 3–6 behaviour.

---

## 6. Running locally

### With a database (the intended deployment)

```bash
cp .env.example .env        # set DATABASE_URL, NEXTAUTH_SECRET, NEXTAUTH_URL
npm run db:up               # PostgreSQL via docker-compose (or your own)
npx prisma migrate deploy
npx prisma db seed
npm run dev                 # http://localhost:3000 -> /login
```

Sign in as `admin@example.com` / `reviewer@example.com` (dev seed passwords
in `PHASE_6_NOTES.md`), open `/dashboard`. In this mode analyze requires the
session and persists to PostgreSQL; if the database write fails the request
fails with `401 AUTH_REQUIRED` / `500 PERSISTENCE_FAILED`.

### Without a database (local file mode)

```bash
# Leave DATABASE_URL unset (or empty) in .env:
GOVERNANCE_AUDIT_STORE=file npm run dev:local
```

State lives in `.governance/` (`audit-ledger.json`, `analyzed-tasks.json`,
`projects.json`) and survives restarts via startup hydration. Remember the
auth caveat above: without a database nobody can sign in through Auth.js
(Phase 6 design), so the dashboard pages redirect to `/login`; the
governance endpoints remain exercisable in tests and via the documented
dev-impersonation flag (`ALLOW_DEV_IMPERSONATION=true`, non-production only).

---

## 7. Tests

New/updated coverage:

| Requirement | Where |
| --- | --- |
| Project listing scoped to the current user | `tests/api/projectsRoute.test.ts` (`GET /api/projects`), `tests/governance/projectPersistence.test.ts` (repository level) |
| Analyze persists Project + TaskComponent rows when DB configured | `projectPersistence.test.ts` (fake Prisma client, owner-tied rows, dropped fields asserted absent) |
| Regression (a): analyze → restart → handoff/approve | `projectPersistence.test.ts` (temp-dir file stores, registry cleared + runtime rebuilt) |
| Regression (b): DB-down analyze → DB-up handoff 200 | `projectPersistence.test.ts` (empty fake DB, fallback warning asserted) |
| DB write failure fails loudly, no silent fallback | `projectPersistence.test.ts` (route 500 + unit `PersistenceError`, 401 without owner) |
| Approve writes audit row tied to project + actor | `projectPersistence.test.ts` (fake FK-checked `ApprovalAuditLog.create` receives `projectId` + `actorUserId`) |
| Handoff from project detail data (LOW/MEDIUM now, HIGH after approval) | `tests/api/projectsRoute.test.ts` + existing `tests/api/handoffRoute.test.ts`; UI in `tests/components/DashboardControls.test.tsx` |
| Audit export scoped to owning user/project | `tests/api/projectsRoute.test.ts` (owner 200, non-owner developer 403, reviewer 200, no cross-project rows, CSV carries `actorUserId`) |
| Dashboard components (approval gating, new-analysis redirect) | `tests/components/DashboardControls.test.tsx` |

Verification (run before committing):

```bash
npx prisma generate   # stub engine env vars in this sandbox (PHASE_6_NOTES §5)
npm run typecheck
npm run lint
npm test
npm run build
```

All green at the Phase 7 commit (see the PR for the run output). Playwright
specs under `e2e/` still require a migrated + seeded database and are not
part of `npm test`.

---

## 8. Exact next finalization tasks

1. **Verify the migration on a throwaway PostgreSQL**: `npx prisma migrate
   deploy` from an empty database, then the drift check in §4 (expect no
   output), then `npx prisma db seed` and a manual dashboard pass
   (login → `/dashboard` shows both seed projects → `/dashboard/new` →
   approve a HIGH seed task as reviewer → handoff downloads).
2. **Run the Playwright suites** (`npm run test:e2e`, `test:e2e:ui`) against
   that seeded database and fix any selector/flow drift in
   `/dashboard/new`.
3. **Decide the local-mirror retention policy**: database mode currently
   mirrors tasks into `.governance/analyzed-tasks.json` best-effort. Either
   document it as a permanent defensive cache, gate it behind an env flag,
   or remove it once no mixed-mode deployments exist.
4. **Multi-instance deployments**: file/memory local stores are
   single-process only. Production must run with `DATABASE_URL` (analyze
   already refuses to fall back); add a startup warning/error when
   `NODE_ENV=production` and the runtime resolves to local mode.
5. **Phase 6 follow-ups still open** (see `PHASE_6_NOTES.md` §9): email
   verification, password reset, session revocation/role-change freshness,
   admin user management, per-account lockout, CI migration verification
   (`migrate deploy` + drift check against a Postgres service container on
   every PR), and secret rotation for `NEXTAUTH_SECRET`.
6. **README refresh**: add the dashboard routes, the database-mode analyze
   contract, and the `GOVERNANCE_PROJECTS_PATH` /
   `GOVERNANCE_ANALYZED_TASKS_PATH` env vars next to the Phase 7 notes
   pointer.
