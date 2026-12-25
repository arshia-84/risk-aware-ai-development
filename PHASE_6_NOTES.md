# Phase 6 Notes: Authentication & Accounts

Branch: `arena/8a8f1433-risk-aware-ai-development` (from `main` @ `5bb0925`).
Scope: real sign-up and sign-in, session-based identity for every governance endpoint, route
protection, and removal of the Phase 5 header-trust shim in production.

---

## 1. What changed (summary)

| Area | Before (Phase 5) | After (Phase 6) |
| --- | --- | --- |
| Identity | `x-actor-email` / `x-actor-role` headers, trusted when `GOVERNANCE_TRUST_ACTOR_HEADERS=true` | Auth.js session cookie. Headers are honoured only in dev (see §4) |
| Sign-in | None | Credentials provider (email + password) at `/login` |
| Sign-up | None | `/signup`, then automatic sign-in and redirect to `/dashboard` |
| Route protection | None (`/` open) | `/`, `/dashboard/*`, `/demo/*` require a session |
| Role selector | Step 5 selector drove identity | Hidden under a session; dev-only otherwise |
| Denied approval | Raw `FORBIDDEN (HTTP 403)` text | "Insufficient role" message naming the role |
| Unauthenticated governance call | `400 MISSING_ACTOR` | `401 UNAUTHENTICATED` |
| Production without secret | Header shim | `501 AUTH_NOT_CONFIGURED` (fails closed) |

Governance endpoints (`approve`, `reject`, `execute`, `audit`) resolve the actor through
`resolveActor()` in `lib/auth/actor.ts`. A valid session is the only production identity.

---

## 2. How authentication works

- **Library:** Auth.js v5 (`next-auth@5.0.0-beta.32`) with the Credentials provider.
- **Password hashing:** `bcryptjs`, cost 12 (`lib/auth/password.ts`). Passwords are never stored
  or logged. A cached dummy hash runs on unknown-email sign-ins so timing does not reveal
  whether an account exists.
- **Password policy:** 8 to 256 characters, and at most 72 UTF-8 bytes (bcrypt ignores bytes past
  72, so longer input is rejected rather than silently truncated). The same Zod schema runs in
  the browser (`lib/auth/validation.ts`) and on the server (`/api/auth/signup`, Auth.js
  `authorize`).
- **Email:** trimmed and lower-cased. Uniqueness is enforced by the database `User.email`
  unique index. A duplicate maps to `409 EMAIL_TAKEN`.
- **Default role:** `developer`. Role elevation is done by an administrator in the database
  (there is no UI for it in Phase 6).
- **Sign-in failures:** all failures produce one generic message ("Invalid email or password").
  The API never says whether the email exists.
- **Rate limiting:** the `auth` bucket (default 30 requests per minute per client IP,
  `RATE_LIMIT_AUTH_PER_MINUTE`) covers `POST /api/auth/signup` and
  `POST /api/auth/callback/credentials`.

### Session strategy: JWT (decision)

We use **JWT sessions** with an **8-hour maximum age** (`SESSION_MAX_AGE_SECONDS`).

- Auth.js Credentials requires JWT sessions. Database sessions are not available with this
  provider.
- Middleware runs on the Edge runtime and can verify the JWT without touching the database.
- The JWT carries `uid` and `role`. Each governance request reads the session cookie
  (`readSessionActor`).
- **Role re-check.** The approval service re-reads the role from PostgreSQL through
  `prismaTasks.resolveActor` (looked up by email), so a demoted user loses approval rights on
  the next request. The persisted role is authoritative. The in-memory repository, used only
  when no database exists, trusts the session role.
- **Trade-off:** a JWT cannot be revoked before it expires. Sign-out clears the cookie, but a
  copied cookie stays valid until its 8-hour expiry. Lowering `SESSION_MAX_AGE_SECONDS` or
  adding a server-side revocation list is a Phase 7 item.

Cookie names: Auth.js uses `authjs.session-token` over plain HTTP and `__Secure-authjs.session-token`
over HTTPS. The cookie is `HttpOnly` and `SameSite=Lax`.

### Route protection

- `src/middleware.ts` (Edge) matches `/`, `/dashboard`, `/dashboard/*`, `/demo`, and `/demo/*`.
  Anonymous requests redirect to `/login?callbackUrl=<original path>`.
- Each protected page also checks the session on the server (defence in depth).
- `/` is protected because it serves the same workspace as `/demo`. Leaving the root public
  would have left the workspace open at the root URL.
- **`/demo` policy (decision): require authentication.** The demo is not public. Its
  approval APIs are also session-gated, so there is no anonymous mode.
- `safeCallbackPath` (`lib/auth/redirect.ts`) allows only same-origin relative paths for
  `callbackUrl`. It rejects protocol-relative values, sign-in and sign-up targets, and values
  over 2048 characters (open-redirect guard).

### Pages

- `/login`: email and password. Redirects to `callbackUrl` (default `/dashboard`) on success.
- `/signup`: name (optional), email, and password. Creates the account, signs in, and redirects
  to `/dashboard`.
- `/dashboard`: account summary, role description, link to the workspace.
- Header (`AccountHeader`): shows the signed-in email, role badge, and a **Log out** button.
  Signed out, it shows Sign in and Create account.

---

## 3. Environment variables

See `.env.example`. The Phase 6 variables are:

| Variable | Required | Notes |
| --- | --- | --- |
| `NEXTAUTH_SECRET` | Yes in production | Signs and encrypts session JWTs. `AUTH_SECRET` is also accepted. Generate with `openssl rand -base64 32`. Production without it returns 501 on governance endpoints. |
| `NEXTAUTH_URL` | Yes in production | Public origin, e.g. `https://risk.example.com`, no trailing slash. |
| `AUTH_TRUST_HOST` | Only behind a trusted proxy with no `NEXTAUTH_URL` | Leave unset otherwise. |
| `ALLOW_DEV_IMPERSONATION` | No (default off) | Server-side. Enables the `x-actor-*` header fallback only when `NODE_ENV !== production`. |
| `NEXT_PUBLIC_ALLOW_DEV_IMPERSONATION` | No (default off) | Build-time flag that shows the dev identity selector in the UI. |
| `RATE_LIMIT_AUTH_PER_MINUTE` | No (30) | Auth bucket. |
| `SEED_ADMIN_PASSWORD`, `SEED_REVIEWER_PASSWORD` | Production seeding only | At least 12 characters. |
| `DATABASE_URL` | Yes for sign-up and sign-in | See §6. |

Remove `GOVERNANCE_TRUST_ACTOR_HEADERS`. It was the Phase 5 shim and has no effect in Phase 6.

### Generating `NEXTAUTH_SECRET`

```bash
openssl rand -base64 32
```

Or, without OpenSSL:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Set the value in your host's secret store (never commit it). Use a different value per
environment. Rotating it signs out every user.

---

## 4. Dev-only impersonation

The `x-actor-email` / `x-actor-role` headers are a **local-development fallback only**.

- They are honoured only when **both** `NODE_ENV !== "production"` **and**
  `ALLOW_DEV_IMPERSONATION=true`. The default is off.
- A valid session always wins over headers.
- A production build ignores headers entirely.
- `NEXT_PUBLIC_ALLOW_DEV_IMPERSONATION=true` shows the selector in the UI. The UI hides it
  whenever a real session is active.

---

## 5. Migrations

Migration history:

1. `20261224000000_init` (Phase 5 baseline). Unchanged.
2. `20261225000000_auth_accounts` (Phase 6). Additive: adds `User.passwordHash` (nullable),
   `User.emailVerified` (nullable), and `User.updatedAt` (defaults to now). Existing rows are
   preserved.

Commands:

```bash
npx prisma migrate deploy      # apply committed migrations (production, CI)
npx prisma migrate dev         # local development: create or apply and regenerate
npx prisma generate            # regenerate the client after schema changes
npm run prisma:seed            # seed the dev accounts and sample project
```

Drift check (expect no output):

```bash
npx prisma migrate diff --from-local-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma --script
```

> **Unverified in the Phase 6 build sandbox.** The sandbox cannot download Prisma's engine
> binaries (TLS error), so `prisma migrate deploy` and `migrate diff` were not executed there.
> `prisma validate` passes and `prisma generate` passes with stub engine paths
> (`PRISMA_SCHEMA_ENGINE_BINARY=/bin/true PRISMA_QUERY_ENGINE_LIBRARY=/bin/true`). Run the
> migration on a throwaway Postgres before deploying, using the drift check above.

---

## 6. Running locally and signing in

1. Start PostgreSQL (`npm run db:up` if you use the compose file), then set `DATABASE_URL` and
   `NEXTAUTH_SECRET` in `.env`.
2. `npx prisma migrate dev`
3. `npm run prisma:seed`
4. `npm run dev`, then open `http://localhost:3000`. You are redirected to `/login`.
5. Sign in with a seeded account, or click **Create account** (new accounts are `developer`).

### Seed accounts (DEV ONLY)

> **DEV-ONLY DEFAULT PASSWORDS. NEVER USE THESE IN PRODUCTION OR ON A PUBLIC HOST.**

| Account | Role | Default password (dev only) |
| --- | --- | --- |
| `admin@example.com` | `admin` | `Admin-dev-2026!` |
| `reviewer@example.com` | `security_reviewer` | `Reviewer-dev-2026!` |

- The seed uses these defaults only outside production, and prints a warning when it does.
- In production, `prisma/seed.ts` **refuses to run** unless `SEED_ADMIN_PASSWORD` and
  `SEED_REVIEWER_PASSWORD` are set (at least 12 characters).
- Re-running the seed resets these two passwords to the value in effect.
- No `developer` account is seeded. Create one through `/signup`.

To promote a user, update the role in the database. The UI cannot do it in Phase 6:

```sql
UPDATE "User" SET role = 'security_reviewer' WHERE email = 'someone@example.com';
```

---

## 7. Mocks, fallbacks, and what is not production-ready

| Item | Behaviour without a database | Notes |
| --- | --- | --- |
| Sign-up | `503 AUTH_STORE_UNAVAILABLE` | There is no file fallback for password hashes. |
| Sign-in | Always fails (`invalid credentials`) | `getAccountRepository()` returns null when `DATABASE_URL` is unset. |
| Governance task store | In-memory, trusts session role | Used by tests and the offline demo. Production uses Prisma. |
| Audit ledger | `GOVERNANCE_AUDIT_STORE=file` or `memory` | Unchanged from Phase 5. |
| Email verification | Not implemented | `emailVerified` is stored and unused. |
| Password reset | Not implemented | |
| Account lockout | Not implemented (rate limit only) | |

Test doubles: `tests/auth/testSession.ts` mocks the session reader. `setAccountRepositoryForTests`
injects an in-memory account repository. Playwright specs sign in with real credentials against
the seeded database.

---

## 8. Verification

Run before committing (see the PR for results):

```bash
npx prisma generate            # with stub engines in this sandbox (see §5)
npm run typecheck
npm run lint
npm test                       # vitest unit + components + e2e in-process suites
npm run build
```

Coverage of the required behaviours:

| Requirement | Test |
| --- | --- |
| Signup creates a user and hashes the password | `tests/auth/accounts.test.ts`, `tests/auth/signupRoute.test.ts` |
| Login returns a session with the role | `tests/auth/authFlow.test.ts` |
| Unauthenticated approve, reject, execute, audit → 401 | `tests/governance/approvalRoutes.test.ts`, `tests/governance/auditRoute.test.ts`, `tests/security/hardeningRoutes.test.ts` |
| Developer cannot approve (403) | `tests/auth/protectedRoutes.test.ts`, `tests/governance/approvalRoutes.test.ts` |
| Security reviewer and admin can approve | `tests/auth/protectedRoutes.test.ts` |
| Protected routes redirect to `/login` | `tests/auth/middleware.test.ts`, `tests/auth/protectedRoutes.test.ts` |
| Forged headers ignored without a session | `tests/auth/protectedRoutes.test.ts`, `tests/auth/actor.test.ts` |
| Client validation (email, password ≥ 8) and "Insufficient role" UI | `tests/components/AuthForms.test.tsx`, `tests/components/ApprovalDrawer.test.tsx` |

The Playwright API and UI specs (`e2e/`) need a migrated, seeded database and are not part of
`npm test`. Run them with `npm run test:e2e` after the seed.

---

## 9. Phase 7 tasks (proposed)

The repository's master prompt does not define a Phase 7. The items below are proposed to close
Phase 6 gaps. Confirm or reorder them before Phase 7 starts.

1. **Email verification:** send a verification link on sign-up, enforce `emailVerified` on
   sign-in, and add a resend endpoint.
2. **Password reset:** token flow with expiry, single use, and no account enumeration.
3. **Session revocation:** a server-side denylist or a session-version check, so logout and role
   changes take effect before JWT expiry.
4. **Admin user management:** an admin UI to list users and change roles, with an audit entry for
   every change.
5. **Account lockout and stronger throttling:** per-account failure counter, plus a Redis-backed
   rate limiter for multi-instance deployments.
6. **Migration verification in CI:** run `prisma migrate deploy` and the drift check against a
   Postgres service container on every PR.
7. **Playwright in CI:** run the `api` and `ui` projects against the seeded database in CI, and
   remove the dev defaults from the e2e configuration.
8. **Audit attribution:** store the account `id` (not only the email) on every audit entry, and
   add a backfill for Phase 5 entries.
9. **Secret hygiene:** rotate `NEXTAUTH_SECRET` with a documented dual-key window.

---

## 10. Addendum: Handoff Prompts (all tiers)

Added after Phase 6 was reviewed and merged. Full detail is in the README ("Handoff prompts").

- `lib/ai/handoffPrompt.ts`: pure `buildHandoffPrompt(task, context)`. It returns Markdown with the
  goal, risk tier, five dimensions, failure modes, required controls, acceptance criteria,
  constraints, governance record, project context, and the footer
  "Paste this prompt into your coding agent (Claude Code, Cursor, Copilot, Aider)."
- `GET /api/tasks/[id]/handoff` returns `{ prompt, format: "markdown", tier, ready }`:
  - LOW and MEDIUM: 200 immediately. MEDIUM notes that peer review is required before merge.
  - HIGH without an APPROVED ledger decision: 409 `APPROVAL_REQUIRED`, no prompt body.
  - HIGH approved: 200. The prompt includes reviewer-selected controls, rationale, reviewer, timestamp,
    `auditId`, and `entryHash`, all read from the audit ledger.
- The workspace shows a Handoff Prompt section (Copy Prompt, Download .md) for every task. HIGH tasks
  show "Approve first" until approved.
- The Monaco snippet that previously showed placeholder code is now labelled
  "Template preview (legacy). Not generated code."
- Project context: GitHub repo comes from `GITHUB_REPO` and base branch from `GITHUB_BASE_BRANCH`
  (default `main`). The project's display name is not stored on governance tasks, so it is omitted.

