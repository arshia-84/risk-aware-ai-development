# Phase P2 — Security Reviewer request workflow + Inbox

Scope: replace the implicit "any security_reviewer may approve" assumption with
an explicit, per-project designation flow. A developer names the reviewer they
want by their unique `@username`; that person accepts in their inbox and
becomes the project's designated approver for HIGH-risk tasks.

## 1. Schema + migration

`prisma/schema.prisma` + `prisma/migrations/20261228000000_phase_p2_reviewer_requests/migration.sql`:

| Model | Added | Notes |
| --- | --- | --- |
| `ReviewRequest` | `id`, `projectId` FK, `requesterId` FK, `reviewerId` FK nullable, `reviewerUsername`, `message?`, `status ReviewRequestStatus`, `createdAt`, `respondedAt?` | Addressed by username; `reviewerId` is stamped when that person accepts/rejects. Indexed on projectId/requesterId/reviewerId/reviewerUsername/status. |
| `Notification` | `id`, `userId` FK, `kind NotificationKind`, `reviewRequestId?`, `title`, `body?`, `readAt?`, `createdAt` | One row per request event (received/accepted/rejected/cancelled); drives the nav badge. |
| `User` / `Project` | back-relations `reviewRequestsSent` / `reviewRequestsReceived` / `notifications`; `Project.reviewRequests` | Cascading deletes with the owning rows. |

Hand-authored SQL follows Prisma's conventions (see `PHASE_6_NOTES.md` §5);
`npx prisma generate`/`validate` pass with the documented stub-engine env vars.

Usernames now ride through auth: `authorizeCredentials` returns `username`,
the JWT/session callbacks carry it (`src/types/next-auth.d.ts`), and
`lib/auth/session.ts`/`actor.ts` surface it as `Actor.username` (dev
impersonation accepts an optional `x-actor-username` header).

## 2. Request flow (service + API)

`lib/governance/reviewerRequests.ts` holds the rules over a
`ReviewerRequestRepository` (Prisma implementation + local no-DB
implementation, wired into the governance runtime like the project store):

* `POST /api/projects/[id]/reviewer-request { reviewerUsername, message? }`
  — owner-only (404 for anyone else's project); the username must exist and
  be `security_reviewer`/`admin`, otherwise **403** with a clear message
  (`REVIEWER_NOT_FOUND` / `REVIEWER_ROLE_REQUIRED`); message capped at 1000
  chars (400). Creates a `PENDING` request → **201**. One pending ask and one
  accepted reviewer per project (409 otherwise). Rate limited **5/min per
  project** (`reviewer-request` bucket keyed by project id,
  `RATE_LIMIT_REVIEWER_REQUEST_PER_MINUTE`, default 5). Naming yourself while
  holding a reviewer/admin role is the "I will handle approvals myself"
  option and starts `ACCEPTED` with `reviewerId` stamped.
* `GET /api/reviewer-requests?status=pending` — current user only: requests
  addressed to the caller's username (`?status=history|accepted|rejected|all`,
  `?box=sent` for requests the caller sent), plus badge counts.
* `POST /api/reviewer-requests/[id]/accept|reject` — only the addressed
  `@reviewerUsername` (403 otherwise); accept stamps `reviewerId`/status
  `ACCEPTED` and cancels any other pending ask for the project; reject sets
  `REJECTED`. Both stamp `respondedAt`, 409 once responded.
* `POST /api/reviewer-requests/[id]/cancel` — requester-only cancel of a
  `PENDING` request (`CANCELLED`).

### Designated approver gate

`approvalService.recordDecision` gained an optional
`findDesignatedReviewer(projectId)` dep (wired by both task routes through
`resolveReviewerRequestRepository`). For **HIGH**-risk tasks in a project with
an `ACCEPTED` request, only that reviewer — matched by user id, username, or
email — or an **admin** may approve/reject; anyone else gets
403 `NOT_DESIGNATED_REVIEWER`. MEDIUM tasks and projects without an accepted
request keep the existing RBAC (`security_reviewer`/`admin`).

## 3. UI

* **Security reviewer choice** (`SecurityReviewerFields`, shared): option A
  "I will handle approvals myself" (enabled only for reviewer/admin accounts)
  and option B "Request another reviewer" with a required username +
  optional message (1000-char counter). Used by:
  * `/dashboard/new` — after the analysis saves the project, the ask (or
    self-designation) is sent; a failed ask never loses the saved project.
  * Project detail (`ReviewerRequestSection`) — shows the latest state
    (none / waiting for @username / accepted by @username / rejected by
    @username / cancelled), the message, and Cancel for a pending ask.
    The approval controls reuse the server's designated-reviewer rule.
* **Inbox** (`/dashboard/inbox`): Pending tab (requester, project, message,
  date, Accept/Reject), History tab (accepted/rejected), plus "Your requests"
  (responses to asks you sent). Opening it marks notifications read.
* **Nav badge** (`AccountHeader`): Inbox link with a count badge =
  pending asks addressed to you + unread accept/reject responses to your asks.

## 4. Tests

| Requirement | Test |
| --- | --- |
| Non-existent / developer username → 403 | `tests/governance/reviewerRequests.test.ts` (mock-Prisma fake client) |
| Inbox listing; accept/reject addressing + transitions | same file (route level) |
| Non-designated reviewer → 403 on approve; designated/admin pass; no-request RBAC unchanged | same file (approve route + service unit, incl. MEDIUM exemption) |
| Requester cancel (and 403 for others) | same file |
| 5/min per-project rate limit | same file |
| Form: username required for option B; request sent after analysis; self option disabled for developers | `tests/components/ReviewerRequestFlow.test.tsx` |
| Project section status + cancel; inbox Accept button | same file |

Two pre-existing exact-shape auth assertions were updated to include the new
`username` field on the authorized user (`tests/auth/accounts.test.ts`,
`tests/auth/prismaUserStore.test.ts`).

## 5. Verification

```
npx prisma generate      # with the stub-engine env vars documented in PHASE_P1_NOTES.md
npm run typecheck        # clean
npm run lint             # clean
npm test                 # 382 tests, 40 files, all passing
npm run build            # clean
npm run build:worker     # clean (OpenNext worker bundle written)
```
