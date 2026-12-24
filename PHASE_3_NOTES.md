# Phase 3 Notes — Governance (RBAC, Approval Endpoints, Immutable Audit Ledger)

## Scope and branch provenance

- Arena session branch: `arena/e1e1a057-risk-aware-ai-development`, branched from
  `main` at `e706dabbff97f92eba684a1f142d76fa6e6c24e3` (the merge of PR #3 /
  Phase 2). Arena fixes the branch name, so a `arena/phase-3-governance` name
  could not be used. The PR targets **`main`** and is **not merged**.
- Spec files `00_MASTER_BUILD_PROMPT.md` and `01`–`06_*.md` are **unchanged**.
- `prisma/schema.prisma` is also **unchanged**: the Phase 0 `ApprovalAuditLog`
  model already has `prevHash`, `entryHash`, `selectedMitigations`,
  `riskSnapshot`, `role`, `decision` and `rationale`, so Phase 3 adds no
  migration. (A migration is still required for a real database; see
  *Known limitations*.)

## Implemented

| Area | Files | Behavior |
| --- | --- | --- |
| RBAC | `lib/auth/rbac.ts` | Roles `developer \| security_reviewer \| admin` (mirrors the Prisma enum). `canApproveTasks`/`authorizeApproval`/`assertCanApprove` allow only reviewers + admins; `canExportAudit`/`authorizeAuditExport` gate the ledger export the same way. Role parsing is normalized (`SECURITY_REVIEWER`, `security-reviewer`, ` Admin `) and unknown values return `null` — no fallback to a default role. |
| Actor resolution | `lib/auth/actor.ts` | Resolves the caller from `x-actor-email` / `x-actor-role` (+ optional `x-actor-id`, `x-actor-name`). Missing/malformed identity → 401; unknown role → 401; **production fails closed with 501** unless `GOVERNANCE_TRUST_ACTOR_HEADERS=true`. A stable actor id is derived from the email when none is supplied. |
| Approval service | `lib/governance/approvalService.ts` | Single trusted decision path: resolve actor → RBAC → task lookup → gating check → mitigation validation → rationale validation → append audit entry → best-effort side effects. Returns typed failures (`FORBIDDEN`, `MITIGATION_REQUIRED`, `MITIGATION_NOT_RECOMMENDED`, `RATIONALE_REQUIRED`, `TASK_NOT_FOUND`, `TASK_NOT_GATED`, `ACTOR_UNKNOWN`, `LEDGER_ERROR`) with HTTP statuses. |
| Approve endpoint | `src/app/api/tasks/[id]/approve/route.ts` | `POST`; requires `security_reviewer`/`admin`, ≥ 1 **recommended** mitigation, and a rationale (≥ 5 chars). Returns the stored entry, the chain verification, the store mode and the side-effect report. |
| Reject endpoint | `src/app/api/tasks/[id]/reject/route.ts` | Same authorization rules. A rejection may have zero acknowledgements (rejecting *because* controls are missing is valid); any supplied mitigation must still be a recommended one. Rationale is always required. |
| Hash chain | `lib/audit/hashChain.ts` | `genesis = "0"×64`; `entryHash = sha256(canonical entry incl. prevHash)`; recursive key-sorted canonical JSON so hashes are runtime independent. `verifyChain()` reports `unexpected_genesis`, `link_mismatch`, `hash_mismatch` or `malformed_entry` with the failing index/entry id. `verifyEntries()` checks a slice's self-integrity. |
| Ledger stores | `lib/audit/store.ts`, `lib/audit/prismaStore.ts` | Append-only `AuditLedgerStore` interface. `InMemoryAuditLedgerStore` (tests), `FileAuditLedgerStore` (atomic tmp+rename JSON, refuses to overwrite a corrupt ledger), `createPrismaAuditLedgerStore()` (`ApprovalAuditLog` via Prisma). All compute `prevHash`/`entryHash` inside a store-level lock, so concurrent approvals cannot fork the chain. |
| Task repositories | `lib/governance/tasks.ts`, `lib/governance/prismaTasks.ts`, `lib/governance/demoCatalog.ts` | `GovernanceTaskRepository` with `findTask`, `resolveActor`, `setTaskStatus`. Prisma implementation uses `TaskComponent`/`User` and **treats the persisted `User.role` as authoritative** (a claimed header role cannot elevate). Demo implementation serves the three HIGH-risk prototype tasks from a static server-side catalog. |
| Audit export | `src/app/api/projects/[id]/audit/route.ts`, `lib/governance/auditReport.ts` | `GET` → JSON report (`projectId`, `generatedAt`, `store`, `chain`, `entries`, `exportedBy`) or `?format=csv` / `Accept: text/csv` → RFC 4180 CSV with `X-Audit-Chain-Verified` / `X-Audit-Chain-Head` headers. |
| Side effects | `lib/governance/sideEffects.ts` | On approval: writes the trusted `APPROVED` state (`approvedGuardrails`) to the Redis state store and enqueues `START_DEVELOPMENT` with `autonomyState: APPROVED` and a distinct `runId`. On rejection: writes `REJECTED` so the worker halts. Best-effort — failures become warnings, never a failed decision. |
| Runtime wiring | `lib/governance/runtime.ts` | Prisma when `DATABASE_URL` connects (probed with `SELECT 1`, 2.5 s timeout); otherwise the deterministic local runtime (demo catalog + file/memory ledger). `setGovernanceRuntime()` is the test seam. |
| Demo wiring | `src/components/RiskAwareDemo.tsx` | The Step 5 approval card now sends real `POST`s. Added: acting-identity selector (reviewer/admin/developer), per-mitigation acknowledgement checkboxes (Approve stays disabled until ≥ 1), an editable rationale per task, audit JSON/CSV buttons, and log lines reporting the API status, audit id, truncated `entryHash` and chain state. Failures leave the task locked; nothing is simulated as approved. |
| Tests | `tests/governance/*` | 73 new tests: RBAC, actor resolution, hash chain + tamper detection, service rules, route contracts, audit JSON/CSV export and tamper reporting. |

## Decision rules (exact)

| Rule | Implementation |
| --- | --- |
| Who may decide | `security_reviewer`, `admin`. `developer` → **403** with the required roles. |
| Role source | Prisma mode: persisted `User.role` (header role is only a claim). Demo mode: claimed header role (documented shim). |
| Task gating | HIGH and MEDIUM tasks may be decided; LOW → **409 `TASK_NOT_GATED`** (LOW never needs a gate). |
| Mitigation acknowledgement | Approve requires ≥ 1 value from `recommendedMitigations`, matched case-insensitively and stored in canonical casing. Unknown values → **400 `MITIGATION_NOT_RECOMMENDED`** with the allowed list. Duplicates are collapsed; max 32. |
| Rationale | Required for approve **and** reject, trimmed, 5–2000 chars → **400 `RATIONALE_REQUIRED`**. |
| Re-decision | The ledger is append-only: a later decision on the same task adds a new chained entry (e.g. approve → later reject). Latest entry wins for task status; every decision stays auditable. |
| Audit fields | `taskId`, `projectId`, `actorId`, `actorEmail`, `role`, `decision`, `rationale`, `selectedMitigations`, frozen `riskSnapshot` (title, tier, score, recommended mitigations, data source, project id, actor email), `createdAt`, `prevHash`, `entryHash`. |
| Ordering | Entry ids are sortable (`base36(time)-counter-random`); the Prisma store orders by `createdAt, id`, so chain order is stable. |

## Persistence: Prisma now, deterministic fallback in the sandbox

- **Prisma path (production intent).** `DATABASE_URL` set and reachable →
  `createPrismaAuditLedgerStore()` writes `ApprovalAuditLog` rows and
  `createPrismaTaskRepository()` reads `TaskComponent`/`User`. `ApprovalAuditLog`
  has no email column, so `actorEmail`, `projectId` and the data source are
  stored **inside the hashed `riskSnapshot` JSON**; reads fall back to the
  related `task.projectId`. `role`, `decision`, `rationale`,
  `selectedMitigations`, `createdAt`, `prevHash` and `entryHash` map directly.
  The Prisma client is typed **structurally** (`PrismaLikeClient`) because this
  sandbox cannot run `prisma generate` (engine CDN blocked).
- **Local fallback (sandbox / no DB).** No `DATABASE_URL`, an unreachable DB, or
  an ungenerated client selects `createLocalGovernanceRuntime()`:
  `DemoTaskRepository` + a JSON ledger at `.governance/audit-ledger.json`
  (`GOVERNANCE_AUDIT_STORE=file`, default) or an in-memory ledger
  (`GOVERNANCE_AUDIT_STORE=memory`). The chosen store is reported by every
  response (`store.mode`, `store.ledger.description`) **and** by
  `GET /api/projects/[id]/audit`, so no caller can mistake the fallback for a
  database. `.governance/` is git-ignored.
- **Demo task catalog.** `/demo` components are simulated, so approving them
  against a real `TaskComponent` row is impossible without a database. The three
  HIGH-risk demo tasks and their mitigations live in
  `lib/governance/demoCatalog.ts` (trusted, server-side, static) — the browser
  cannot supply its own mitigations or risk snapshot. Demo entries belong to the
  synthetic project `demo-project`.

## Hash chain details

```
entryHash = sha256( stableStringify(entry without entryHash) )
prevHash  = previous.entryHash, or "0"×64 for the first entry
```

- The payload includes `prevHash`, so editing a link also breaks the entry hash.
- Key order is normalized recursively; arrays keep their order. Identical
  entries therefore hash identically in JSON, Prisma and memory stores.
- `verifyChain()` checks linkage **before** recomputing each hash, which
  distinguishes a deleted/reordered entry (`link_mismatch` /
  `unexpected_genesis`) from an edited one (`hash_mismatch`).
- `GET /api/projects/[id]/audit` verifies (a) self-integrity of the project
  slice and (b) linkage of the **whole** ledger, and reports both
  (`chain.verified`, `chain.globalChain`). A project-scoped export can therefore
  still detect a deletion that happened in another project.
- Consequences by design: changing a `User` email or a task's project is **not**
  covered (the snapshot freezes both), while editing `role`, `decision`,
  rationale, mitigations, risk snapshot, `createdAt` or the hashes is detected.

## Verification performed (this sandbox)

| Step | Result |
| --- | --- |
| `npm ci --legacy-peer-deps` | ✅ (478 packages; existing NextAuth/React peer conflict) |
| `npm test` | ✅ **172/172 tests** (46 Phase 1 + 53 Phase 2 + 73 Phase 3) |
| `npm run typecheck` | ✅ clean |
| `npm run lint` | ✅ no warnings/errors (the known `next lint` deprecation notice remains) |
| `npm run build` | ✅ compiled; `/api/tasks/[id]/approve`, `/api/tasks/[id]/reject`, `/api/projects/[id]/audit`, `/demo` registered |
| Live HTTP smoke test (`next start`) | ✅ 401 without identity, 403 developer, 400 missing mitigation (+ allowed list), 200 reviewer approval with `chain.verified: true`, JSON + CSV audit export, `.governance/audit-ledger.json` written |
| Tamper detection (live) | ✅ entry edited on disk → after restart the audit endpoint returned `chain.verified: false`, `hash_mismatch` at index 0 |
| Prisma path | ⚠️ **not executed** — no PostgreSQL and no generated client here. Covered by structural types + the mapping/chain unit tests, not by a live DB run. |
| Redis/BullMQ side effects | ⚠️ **not executed** — no Redis here; the live run reported `REDIS_URL is not configured; the development job was not queued.` as a warning (decision still recorded). |
| NextAuth session auth | ❌ Not implemented (Phase 4). Header identity is the documented shim. |

`serverExternalPackages: ["bullmq", "ioredis", "@prisma/client"]` was added to
`next.config.ts`: the approval routes import BullMQ, and bundling it pulled in
optional `@valkey/valkey-glide` imports (build warning). Server externals are
loaded by Node at runtime, as intended for server-only libraries.

## Known limitations / deliberate gaps

1. **Authentication is a shim.** Identity comes from headers. Production fails
   closed (501) unless explicitly opted in; Phase 4 must replace this with
   NextAuth sessions and remove `GOVERNANCE_TRUST_ACTOR_HEADERS` from any
   deployment.
2. **No Prisma migration was added** (schema unchanged). A real deployment needs
   `prisma migrate dev` for the Phase 0 baseline before the Prisma ledger works.
3. **Ledger caching and concurrency.** The file ledger caches entries in memory
   after the first read, so edits made by another process are only observed after
   a restart. The Prisma store re-reads on every call, but the append lock is
   in-process — a multi-instance deployment needs a DB-level lock (advisory lock
   or a `SERIALIZABLE` transaction) to keep single-writer chain semantics.
4. **Chain anchoring.** The chain is tamper-*evident*, not tamper-*proof*: an
   attacker with full rewrite access could recompute the whole chain. Periodic
   head-hash export/signing (KMS) is the Phase 4+ follow-up.
5. **MEDIUM peer review** is only *recordable* here (the service accepts MEDIUM
   decisions, the demo wires HIGH only). The peer-review state machine, reviewer
   assignment and merge gating remain open.
6. **Audit export** returns the whole project slice — no pagination, date filters
   or signature. CSV flattens the risk snapshot to the main columns.
7. **`taskStatusUpdated` is `false` in demo mode** by design (no DB rows); the
   response says so instead of pretending a row was written.

## Exact next tasks (Phase 4)

1. Replace header identity with NextAuth/Auth.js sessions; map `session.user`
   role → `Role`, drop the header shim (fail closed if a session is absent).
2. MEDIUM peer review: assignment, reviewer decisions, `PEER_REVIEW` →
   `COMPLETED` transitions, merge gating on approval, reviewer identity persisted.
3. Prisma migration (baseline + Phase 2 statuses) and a live integration test of
   `ApprovalAuditLog` writes, `TaskComponent.status` updates and chain
   verification against PostgreSQL.
4. Chain hardening: DB advisory lock for appends, head-hash signing/anchor
   export, retention policy, and an audit-verification CLI.
5. `lib/vcs/github.ts` (Octokit) — branches, commits, PRs for verified LOW tasks;
   draft PRs for gated tasks; attach risk + mitigation metadata.
6. Wire the dashboard to real analysis + SSE telemetry, including the MEDIUM diff
   viewer and the HIGH gate checklist backed by these endpoints.
7. Rate limiting, CSRF considerations for the approval routes, and Playwright
   E2E coverage of the demo gate.
