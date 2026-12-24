# Risk-Aware AI Development

> **“Let AI Build. Let Risk Decide.”**

A production-minded MVP where an AI agent's autonomy scales inversely with the
risk of each engineering task: **LOW** risk → full auto-build, **MEDIUM** →
assisted (peer review), **HIGH** → human-gated approval before any code is
generated or deployed.

This repository is being built in phases. The scaffold, Risk Engine and autonomy
pipeline are in place; **Phase 3 adds the governance layer** — RBAC-gated
approval endpoints, an immutable hash-chained audit ledger, and a demo gate that
calls them for real.

## Spec files (source of truth — do not edit)

The product requirements and task breakdown live in the repo root:

- `00_MASTER_BUILD_PROMPT.md` — master MVP specification
- `01_ARCHITECTURE_AND_DATABASE.md`
- `02_AI_RISK_CLASSIFICATION_ENGINE.md`
- `03_AUTONOMOUS_DEV_AND_SANDBOX_RUNNER.md`
- `04_HUMAN_APPROVAL_AND_AUDIT_LEDGER.md`
- `05_FRONTEND_DASHBOARD_AND_LIVE_TELEMETRY.md`
- `06_DEPLOYMENT_AND_LAUNCH_CHECKLIST.md`

See `PHASE_0_NOTES.md` for the scaffold, `PHASE_1_NOTES.md` for the Risk Engine,
`PHASE_2_NOTES.md` for the autonomy pipeline, verification fallbacks, and local
worker setup, and `PHASE_3_NOTES.md` for the governance layer, its RBAC model,
the audit hash chain, and the sandbox persistence fallback.

## Stack

### Phase 3 — Governance

- `lib/auth/rbac.ts` — `developer | security_reviewer | admin`; only reviewers and
  admins may decide on gated tasks, checked server-side on every mutating route.
- `lib/auth/actor.ts` — actor resolution shim (dev headers) that fails closed in
  production until NextAuth sessions land.
- `POST /api/tasks/[id]/approve` — requires `security_reviewer`/`admin`, at least
  one acknowledged recommended mitigation, and a rationale; records the decision.
- `POST /api/tasks/[id]/reject` — same authorization rules; rationale required.
- `lib/audit/hashChain.ts` — `prevHash`/`entryHash` sha256 chaining with
  `verifyChain()` tamper detection (edits, deletions, reordering).
- `lib/audit/store.ts` / `lib/audit/prismaStore.ts` — append-only ledger over
  Prisma `ApprovalAuditLog`, with a documented JSON-file fallback when no database
  is reachable.
- `GET /api/projects/[id]/audit` — JSON compliance report (JSON/CSV) including a
  chain verification result.

### Phase 2 — Autonomy Pipeline

- BullMQ/ioredis development and Human Approval Gate queues; Redis-backed task states.
- LOW auto-generation/verification, MEDIUM reviewable diffs and peer-review state, HIGH interception before generation.
- Structured code generation with guardrails and a deterministic offline mock; Docker/Vitest verification with offline Tree-sitter and optional Semgrep.

### Phase 1 — Risk Engine

- `lib/risk/scoring.ts` — 5 weighted dimensions (Data Sensitivity, Auth/AuthZ Impact,
  Financial/Billing Exposure, Infra/Schema Mutation, External API Blast Radius)
  → weighted composite 0–100, tiered LOW/MEDIUM/HIGH.
- `lib/risk/policyEngine.ts` — deterministic overrides: payments/auth/RBAC (+ encryption,
  oauth, sessions, Stripe, billing) pinned to HIGH with min 80 regardless of LLM score;
  SQL/migrations/permissions/rate-limits/validation/webhooks forced ≥ MEDIUM.
- `lib/risk/llm.ts` — requirement decomposition (OpenAI when `OPENAI_API_KEY` set;
  deterministic keyword fallback otherwise), Zod-validated.
- `lib/risk/pipeline.ts` — orchestrates parse → decompose → score → policy → aggregate.
- `POST /api/projects/analyze` — Zod-validated JSON response.
- `POST /api/projects/analyze/stream` — SSE stream of stage events + final result.

### Phase 0 scaffold

- **Next.js 15** (App Router) + **React 19** + **TypeScript (strict)**
- **Tailwind CSS** + **PostCSS** + **Autoprefixer**
- **ESLint** (`eslint-config-next`) + **Prettier** (`prettier-plugin-tailwindcss`)
- **Prisma** + **PostgreSQL 16**
- **BullMQ** + **ioredis** (Redis 7) — worker queue and task state
- **Zod**, **Octokit**, **Monaco** (`@monaco-editor/react`), **Framer Motion**,
  **NextAuth** (`next-auth`) — installed for later phases; not yet wired up
- **lucide-react** — icons for the prototype demo UI

## Project structure

```
.
├─ docker-compose.yml        # Postgres 16 + Redis 7 (healthchecked, named volumes)
├─ .env.example              # copy to .env and fill in
├─ lib/risk/                 # Risk Engine (Phase 1)
│  ├─ types.ts               # shared types
│  ├─ scoring.ts             # 5 weighted dims → composite 0-100 + tiers
│  ├─ policyEngine.ts        # deterministic HIGH/MEDIUM overrides
│  ├─ llm.ts                 # requirement decomposition (OpenAI + fallback)
│  ├─ pipeline.ts            # parse → decompose → score → policy → aggregate
│  └─ schema.ts              # Zod request/response contracts
├─ prisma/
│  ├─ schema.prisma          # User / Project / TaskComponent / ApprovalAuditLog
│  └─ seed.ts                # 1 admin + 1 security_reviewer + 1 sample project
├─ lib/auth/                 # RBAC + actor resolution (Phase 3)
├─ lib/audit/                # hash chain, ledger stores (Phase 3)
├─ lib/governance/           # approval service, task repos, runtime wiring (Phase 3)
├─ tests/                    # Vitest unit tests (risk, autonomy, governance)
└─ src/
   ├─ app/
   │  ├─ layout.tsx  page.tsx  globals.css
   │  ├─ demo/page.tsx        # mounts the prototype demo
   │  └─ api/projects/analyze/
   │     ├─ route.ts          # POST /api/projects/analyze (JSON)
   │     └─ stream/route.ts   # POST .../stream (SSE)
   └─ components/
      └─ RiskAwareDemo.tsx    # prototype UI (moved from repo-root .tsx)
```

## Local development

Prerequisites: **Node 20+** (Node 22 recommended), **Docker** (for Postgres, Redis and isolated tests).

```bash
# 1. Install dependencies
npm install

# 2. Start Postgres + Redis
docker compose up -d

# 3. Configure environment
cp .env.example .env
# (edit .env — defaults work for local docker compose)

# 4. Create the database schema and seed sample data
npm run prisma:migrate      # runs `prisma migrate dev`
npm run prisma:seed         # runs prisma/seed.ts

# 5. Run the dev server
npm run dev                 # http://localhost:3000
```

Visit `/` for the landing page, `/demo` for the prototype UI (unchanged simulation),
and call the API for real analysis:

```bash
curl -X POST http://localhost:3000/api/projects/analyze \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Add Stripe payment processing with RBAC admin controls"}'
```

Exercise the Phase 3 approval gate (see `PHASE_3_NOTES.md` for the full flow):

```bash
# A developer is refused (403) — RBAC is enforced server-side.
curl -i -X POST http://localhost:3000/api/tasks/payment-integration/approve \
  -H 'Content-Type: application/json' \
  -H 'x-actor-email: developer@example.com' -H 'x-actor-role: developer' \
  -d '{"rationale":"Looks fine.","selectedMitigations":["Verify raw-body webhook HMAC signatures"]}'

# A security reviewer approves after acknowledging a mitigation.
curl -X POST http://localhost:3000/api/tasks/payment-integration/approve \
  -H 'Content-Type: application/json' \
  -H 'x-actor-email: reviewer@example.com' -H 'x-actor-role: security_reviewer' \
  -d '{"rationale":"HMAC + idempotency verified with the payments team.","selectedMitigations":["Verify raw-body webhook HMAC signatures"]}'

# Export the hash-chained audit ledger (JSON, or ?format=csv).
curl 'http://localhost:3000/api/projects/demo-project/audit?format=csv' \
  -H 'x-actor-email: reviewer@example.com' -H 'x-actor-role: security_reviewer'
```

## Useful scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Next.js dev server |
| `npm run build` | Production build (also type-checks + lints) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest unit tests (`tests/risk/`, `tests/autonomy/`, `tests/governance/`) |
| `npm run test:watch` | Vitest watch mode |
| `npm run worker:dev` | Start the development queue consumer (see `PHASE_2_NOTES.md`) |
| `npm run worker:enqueue -- LOW "task"` | Enqueue a local example task |
| `npm run lint` | `next lint` |
| `npm run prisma:generate` | Generate Prisma client |
| `npm run prisma:validate` | Validate `schema.prisma` (no network needed) |
| `npm run prisma:migrate` | Apply migrations |
| `npm run prisma:seed` | Seed users + sample project |
| `npm run db:up` / `db:down` | Start / stop docker compose services |

## Status

✅ Phase 0 scaffold — see `PHASE_0_NOTES.md`.
✅ Phase 1 Risk Engine — see `PHASE_1_NOTES.md`.
✅ Phase 2 Autonomy Pipeline — see `PHASE_2_NOTES.md`.
✅ Phase 3 Governance — see `PHASE_3_NOTES.md`.
