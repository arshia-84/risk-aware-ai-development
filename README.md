# Risk-Aware AI Development

> **“Let AI Build. Let Risk Decide.”**

A production-minded MVP where an AI agent's autonomy scales inversely with the
risk of each engineering task: **LOW** risk → full auto-build, **MEDIUM** →
assisted (peer review), **HIGH** → human-gated approval before any code is
generated or deployed.

This repository is being built in phases. **This is Phase 0: the runnable
project foundation.** No MVP features are implemented yet — only the scaffold,
tooling, database schema, and the relocated prototype demo.

## Spec files (source of truth — do not edit)

The product requirements and task breakdown live in the repo root:

- `00_MASTER_BUILD_PROMPT.md` — master MVP specification
- `01_ARCHITECTURE_AND_DATABASE.md`
- `02_AI_RISK_CLASSIFICATION_ENGINE.md`
- `03_AUTONOMOUS_DEV_AND_SANDBOX_RUNNER.md`
- `04_HUMAN_APPROVAL_AND_AUDIT_LEDGER.md`
- `05_FRONTEND_DASHBOARD_AND_LIVE_TELEMETRY.md`
- `06_DEPLOYMENT_AND_LAUNCH_CHECKLIST.md`

See `PHASE_0_NOTES.md` for what was scaffolded, what was intentionally left
out, known issues, and the next phase.

## Stack (Phase 0)

- **Next.js 15** (App Router) + **React 19** + **TypeScript (strict)**
- **Tailwind CSS** + **PostCSS** + **Autoprefixer**
- **ESLint** (`eslint-config-next`) + **Prettier** (`prettier-plugin-tailwindcss`)
- **Prisma** + **PostgreSQL 16**
- **BullMQ** + **ioredis** (Redis 7) — reserved for the worker queue
- **Zod**, **Octokit**, **Monaco** (`@monaco-editor/react`), **Framer Motion**,
  **NextAuth** (`next-auth`) — installed for later phases; not yet wired up
- **lucide-react** — icons for the prototype demo UI

## Project structure

```
.
├─ docker-compose.yml        # Postgres 16 + Redis 7 (healthchecked, named volumes)
├─ .env.example              # copy to .env and fill in
├─ prisma/
│  ├─ schema.prisma          # User / Project / TaskComponent / ApprovalAuditLog
│  └─ seed.ts                # 1 admin + 1 security_reviewer + 1 sample project
└─ src/
   ├─ app/
   │  ├─ layout.tsx  page.tsx  globals.css
   │  └─ demo/page.tsx        # mounts the prototype demo
   └─ components/
      └─ RiskAwareDemo.tsx    # prototype (moved from repo-root .tsx)
```

## Local development

Prerequisites: **Node 18+**, **Docker** (for Postgres + Redis).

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

Visit `/` for the landing page and `/demo` for the prototype UI.

## Useful scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Next.js dev server |
| `npm run build` | Production build (also type-checks + lints) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | `next lint` |
| `npm run prisma:generate` | Generate Prisma client |
| `npm run prisma:validate` | Validate `schema.prisma` (no network needed) |
| `npm run prisma:migrate` | Apply migrations |
| `npm run prisma:seed` | Seed users + sample project |
| `npm run db:up` / `db:down` | Start / stop docker compose services |

## Status

✅ Phase 0 scaffold complete. See `PHASE_0_NOTES.md` for verification results and
the Phase 1 plan.
