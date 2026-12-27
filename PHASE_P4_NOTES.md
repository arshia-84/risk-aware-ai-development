# Phase P4 notes — reviewer opt-in, Risk Breakdown data, username changes

Three follow-up feature/fix sets after P3. No changes to `00_MASTER_BUILD_PROMPT.md`
or `01–06_*.md`.

## A. A developer can opt in as security reviewer

### Schema
* `User.availableAsReviewer Boolean @default(false)` (prisma/schema.prisma).
* Migration `prisma/migrations/20261229000000_phase_p4_reviewer_availability`:
  a single `ALTER TABLE "User" ADD COLUMN … NOT NULL DEFAULT false`, so every
  existing row keeps the previous behaviour (no data rewritten).
  Hand-authored (the sandbox cannot fetch the Prisma schema engine — same
  limitation as the earlier migrations); verify with
  `npx prisma migrate diff --from-local-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --script`
  (expect empty output) before `migrate deploy`.

### Reviewer requests
* `POST /api/projects/[id]/reviewer-request` no longer rejects a `developer`
  handle. Any **existing** user can be asked; a missing username still answers
  403 `REVIEWER_NOT_FOUND` with a clear message. The 201 response now carries
  `reviewerRole` and `reviewerAvailableAsReviewer` so the project page can explain
  that a developer must tick the opt-in box first.
* `POST /api/reviewer-requests/[id]/accept` accepts an optional body
  `{ "availableAsReviewer": true }` (alias `agreeToActAsReviewer`). Only the
  addressed user may respond (matching prefers the stamped `reviewerId`, then the
  `reviewerUsername` snapshot). A `developer` that has **not** ticked the box gets
  403 `REVIEWER_OPT_IN_REQUIRED`; ticking it persists
  `User.availableAsReviewer = true` (best-effort). Rejecting never needs the box.
* Self-designation ("I will handle approvals myself") stays limited to
  `security_reviewer`/`admin` (`REVIEWER_ROLE_REQUIRED` otherwise): a developer
  opts in by accepting a request addressed to them, never by self-approving.
* HIGH-risk approval gate (`lib/governance/approvalService.ts`): the project's
  ACCEPTED reviewer may approve/reject HIGH-risk tasks **even as a developer**.
  `security_reviewer`/`admin` keep working; a non-designated user still gets
  403 `NOT_DESIGNATED_REVIEWER`; admin bypass unchanged. MEDIUM tasks keep the
  plain role gate. Task lookup now precedes the role check, so an unknown task
  always answers 404 `TASK_NOT_FOUND`.
* Inbox (`/dashboard/inbox`) shows the "I agree to act as security reviewer for
  this project" checkbox on every pending row and disables Accept for developers
  until it is ticked. The project page status line distinguishes "waiting
  (developer must opt in)" and "developer reviewer accepted".
* `PATCH /api/user/availability` `{ "availableAsReviewer": boolean }` backs the
  "Available to act as security reviewer" toggle on `/dashboard/settings`.

### Storage
* `lib/auth/userProfile.ts` — structural Prisma store (`User.findById`,
  `findByUsername`, `update`, `setAvailableAsReviewer`) plus an in-memory store
  and a `setUserProfileStoreForTests` seam. Without `DATABASE_URL` the store is
  `null` and the write endpoints answer 503 `AUTH_STORE_UNAVAILABLE` (accounts
  already require a database, so this is never a silent data loss).

## B. Risk Breakdown chart data

Root causes addressed:

1. `TaskComponent.dimensions` is a JSON column, but a row can hold a JSON
   *string* (hand-written seed, importer, text-mode driver). `mapPrismaTaskRow`
   only accepted objects, dropping the dimensions entirely → zero-length bars.
   `lib/risk/dimensions.ts` (`parseRiskDimensions`) now accepts object, JSON
   string, numeric strings and nested `{ dimensions | values }`, and both
   `lib/governance/projects.ts` and `lib/governance/prismaTasks.ts` use it.
2. The P3 charts each took pre-aggregated props, so any caller-side shape
   mismatch rendered blank SVGs. `src/components/charts/riskChartData.ts`
   (`parseRiskChartTask` / `buildRiskChartData`) normalizes a whole task array:
   tier casing, numeric-string scores, score→tier fallback, tier counts,
   highest/average score and the element-wise dimension average.
3. `src/components/charts/RiskBreakdown.tsx` (client, `useMemo` on the tasks
   array) renders gauge + distribution + dimension bars from that single array
   and shows an explicit empty state — "No tasks yet — run analysis to populate
   the risk breakdown." (`data-testid="risk-breakdown-empty"`) — instead of a
   blank SVG. A second, explanatory state covers "tasks exist but carry no
   dimension scores".
4. The project page maps fields explicitly (`chartTasks` with
   `riskLevel`/`riskScore`/`dimensions`) instead of relying on incidental shape
   compatibility.

## C. Users can change their own username

* `PUT /api/user/username` `{ username }`
  * 401 `UNAUTHENTICATED` without a session.
  * Zod: trimmed, 3–30 chars of `[A-Za-z0-9_.-]`, reserved-word hook
    (`isReservedUsername`, shared with signup — the list is empty today), then
    normalized exactly like signup (lowercase).
  * 400 `INVALID_INPUT` / `USERNAME_UNCHANGED`, 409 `USERNAME_TAKEN`
    (pre-checked, with the unique index as the race-safe authority so a raw
    P2002 never becomes a 500), 503 `AUTH_STORE_UNAVAILABLE`.
  * 429 `RATE_LIMITED`: a new `username` rate-limit bucket (5 per hour per user,
    `RATE_LIMIT_USERNAME_PER_HOUR` / `RATE_LIMIT_USERNAME_WINDOW_SECONDS`).
  * Logs `[profile] username changed for user <id>: @old → @new` (no secrets).
  * Returns `{ ok: true, username }`.
* `GET /api/user` returns `{ id, email, name, username, role, availableAsReviewer }`.
* `/dashboard/settings` gains a Username section (`UsernameForm`): current
  handle, input + Save, inline validation, success notice, and a dedicated
  "already taken" message for 409. After saving it calls
  `useSession().update({ username })` (the JWT callback now honours
  `trigger === "update"`) and `router.refresh()`, so the nav shows the new handle
  without a hard reload.
* Historical snapshots are preserved: `ReviewRequest.reviewerUsername` is never
  rewritten. Inbox history matches the stamped `reviewerId` first
  (`listRequestsForReviewer`), so answered requests follow the account after a
  rename; only a still-PENDING request addressed to the *old* handle would need
  the requester to re-address it (documented in the Settings copy).

## Tests added

* `tests/governance/reviewerOptIn.test.ts` — developer accept requires the
  opt-in (403 `REVIEWER_OPT_IN_REQUIRED`), accept with it, only-addressed-user,
  designated developer approves HIGH tasks, non-designated reviewer gets
  403 `NOT_DESIGNATED_REVIEWER`, admin bypass, opt-in persistence (service), and
  developer rejection without the box.
* `tests/components/RiskBreakdown.test.tsx` — numeric labels/bars for
  LOW/MEDIUM/HIGH + dimensions, JSON-string dimensions, average dimension math,
  empty state (no SVG), and "no dimension scores" state.
* `tests/api/usernameRoute.test.ts` — 401 / 400 / 409 / 200 / 429 / 503 and
  `GET /api/user`.
* `tests/components/ProfileSettings.test.tsx` — username form (current handle,
  save + session update, taken error, client validation), availability toggle,
  and the inbox opt-in checkbox (required for developers, optional for
  reviewers).

`tests/components/SettingsPage.test.tsx` and the reviewer-request route test were
updated for the new behaviour (developer handles are addressable; the settings
page now renders the username/availability sections).

## Verification

`npm run typecheck && npm run lint && npm test && npm run build && npm run build:worker`
(415 tests across 44 files). `prisma generate`/`migrate` were **not** run against a
database in this environment, as instructed.
