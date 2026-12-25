# Finalization Notes

The finalization pass makes the app production-oriented in three ways:
**single-place domain configuration**, **prompt-only output** (code delivery
removed), and a **required real AI API key** (no silent mock fallbacks).
Spec files `00_MASTER_BUILD_PROMPT.md` and `01–06_*.md` were not modified.

## 1. Domain configuration (`lib/config/appUrl.ts`)

New module, single source of truth for the public origin:

```ts
getAppUrl(env?)        // NEXT_PUBLIC_APP_URL → NEXTAUTH_URL → AUTH_URL → http://localhost:3000
getPinnedAppUrl(env?)  // same chain, null when nothing is pinned
```

Used everywhere an absolute URL is needed:

- `src/middleware.ts` — login redirects use the pinned origin instead of the
  internal proxy host (falls back to the request origin when unpinned).
- `src/app/layout.tsx` — `metadataBase: new URL(getAppUrl())`.
- `lib/auth/config.ts` — `resolveTrustHost()` trusts the configured host when
  a domain is pinned via `NEXT_PUBLIC_APP_URL`/`NEXTAUTH_URL`.

`.env.example` documents `NEXT_PUBLIC_APP_URL="https://app.example.com"` and
instructs operators to set `NEXTAUTH_URL` to the **same value**: Auth.js
builds its callback/redirect URLs from `NEXTAUTH_URL`, while the app uses
`NEXT_PUBLIC_APP_URL`. `README.md` gained a "Configure your domain" section.

## 2. Prompt-only output (removed features)

The handoff prompt is now the only artifact. Deleted:

| Removed | Notes |
| --- | --- |
| `src/components/editor/CodeDiff.tsx` (+ `@monaco-editor/react`) | Monaco diff viewer and the legacy template-preview snippet (`selectedCodeDiffFiles`, "Template preview (legacy)") removed from the workspace. |
| `lib/ai/codeGenerator.ts` | Guardrail catalog + OpenAI/fallback file generator. |
| Execution pipeline | `POST /api/tasks/[id]/execute`, `lib/autonomy/*`, `lib/sandbox/*` (static checks + Docker runner), `lib/queue/*` (BullMQ), `src/workers/*`, deps `bullmq`, `diff`, `tree-sitter-*`. |
| VCS integration | `lib/vcs/github.ts`, `src/app/api/vcs/*` routes, Octokit (`octokit` dep), "Create PR" buttons, VCS status banner/panels, `RATE_LIMIT_VCS_*`, health `checks.vcs`. |
| Client surface | `executeTaskApi`, `fetchVcsStatusApi`, `requestTaskPullRequestApi`, `generatedCode`/`prState` UI state; `UiTaskStatus` slimmed to `PENDING \| BLOCKED_APPROVAL \| APPROVED \| REJECTED`. |
| Labels | All "Simulated"/"Template preview (legacy)"/demo-only affordances removed from the workspace UI; the telemetry strip now counts handoff readiness. |

Post-decision side effects (`lib/governance/sideEffects.ts`) no longer enqueue
anything: the report shape is preserved, but it now explicitly reports
"nothing queued" — the audit ledger entry is the durable record, and the
handoff prompt is the deliverable. `GOVERNANCE_ENQUEUE`, `SANDBOX_*`,
`SEMGREP_*`, and `GITHUB_TOKEN` env vars are gone (see `.env.example`).
The Dockerfile `worker` target and the compose `worker` service were removed;
CSP no longer allows the jsDelivr Monaco host; `next.config.ts` dropped the
Tree-sitter tracing includes.

Kept intact: risk engine + deterministic policy overrides, Human Approval
Gate (RBAC, mitigations, rationale, hash-chained ledger), Phase 7 project
persistence (database mode still fails loudly — no silent local fallback),
audit export, rate limiting, auth.

## 3. Required AI API (`lib/ai/provider.ts`)

One gate for both LLM call sites (decomposition + handoff generation):

- **Providers**: OpenAI default (`AI_PROVIDER=openai`, `OPENAI_API_KEY`,
  `OPENAI_MODEL`, default `gpt-4o-mini`); Anthropic optional
  (`AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, default
  `claude-sonnet-4-5`). Placeholder-looking keys count as unconfigured.
- **No key → fail loudly**: `AiNotConfiguredError` → HTTP
  `503 { code: "AI_NOT_CONFIGURED" }` from analyze and handoff; the UI shows
  an explicit "AI is not configured…" message. Provider HTTP/network failures
  → `502 AI_UPSTREAM_FAILED`. `/api/health` reports
  `checks.ai: { configured, provider, model, mockEnabled }` and `degraded`
  when unconfigured.
- **Mock is test-only**: the deterministic decomposition templates and the
  handoff template (`lib/ai/handoffPrompt.ts`) are reachable **only** when
  `ALLOW_MOCK_AI=true` **and** `NODE_ENV=test` (`isMockAiEnabled`). The
  Vitest setup (`tests/setup/node.ts`) enables it suite-wide; tests for the
  fail-loud path stub it off. Dev/production ignore the flag entirely.

### Analysis (LLM → deterministic policy)

`lib/risk/llm.ts` now requires a real LLM call: structured JSON (Zod
validated) with title, domain, affected layers, the **5 dimension scores**,
description, why-risky reasoning, failure modes (`whatCouldGoWrong`),
recommended action, and **acceptance criteria**. Ids stay deterministic:
`stableId(prompt, title)` (Phase 7's per-request persistence suffixing is
unchanged). Scoring and **policy overrides still run after the LLM** in
`lib/risk/pipeline.ts`: payments/billing/Stripe, auth/OAuth/JWT/sessions,
RBAC, and encryption components are pinned HIGH (min 80) regardless of the
model's dimensions — covered by a mocked-LLM test that returns near-zero
dimensions for a payments component and still gets HIGH. Response `source`
is now `"llm" | "mock"` (mock only in tests).

### Handoff generation (LLM-written, gate-first)

`lib/ai/llmHandoff.ts` generates the Markdown prompt from the task's verified
facts: title, goal, tier, dimension scores, reasoning, failure modes,
approved mitigations, reviewer rationale, audit metadata (id + entry hash),
acceptance criteria, and constraints, ending with the "paste into your
coding agent" footer. Invariants that do not depend on the model:

- The HIGH approval gate is checked **before** any provider call
  (`HandoffLockedError` → route 409 `APPROVAL_REQUIRED`).
- After generation, the audit ID is verified present for approved HIGH
  tasks; if the model dropped it, a factual "Governance (verified facts)"
  block is appended. The footer is likewise guaranteed.
- The deterministic template (`buildHandoffPrompt`) remains only as the
  test-mock path.

## 4. Production environment variables

See `.env.example` (annotated) and `DEPLOYMENT.md` (matrix). The essentials:

```bash
DATABASE_URL="postgresql://username:password@host:5432/dbname?schema=public"
NEXT_PUBLIC_APP_URL="https://app.example.com"   # your production domain
NEXTAUTH_URL="https://app.example.com"          # SAME value as above
NEXTAUTH_SECRET="…"                              # openssl rand -base64 32
AI_PROVIDER="openai"                             # or "anthropic"
OPENAI_API_KEY="sk-…"                            # required (openai)
OPENAI_MODEL="gpt-4o-mini"                       # optional override
# ANTHROPIC_API_KEY="sk-ant-…"                   # only if AI_PROVIDER=anthropic
# REDIS_URL + RATE_LIMIT_STORE=redis             # optional, shared rate limits
```

No secrets are committed; `.env` stays gitignored.

## 5. Run locally (Postgres + AI key)

```bash
npm install --legacy-peer-deps
cp .env.example .env          # set OPENAI_API_KEY + NEXT_PUBLIC_APP_URL/NEXTAUTH_URL
docker compose up -d          # Postgres 16 (+ Redis 7 for optional rate-limit store)
npm run prisma:migrate        # or: npx prisma migrate deploy
npm run prisma:seed           # admin@example.com / reviewer@example.com (dev passwords)
npm run dev                   # http://localhost:3000
```

Local file mode (no Postgres) also works — `npm run dev:local` — but the AI
key is required there too; without it analyze/handoff return 503 by design.
For tests only: `ALLOW_MOCK_AI=true` with `NODE_ENV=test` (the suite sets
both itself).

## 6. Tests

- **New**: `tests/config/appUrl.test.ts` (URL precedence, host trust),
  `tests/ai/provider.test.ts` (provider/model config, mock gate matrix,
  OpenAI/Anthropic transports with mocked fetch, 503/502 errors),
  `tests/risk/llm.test.ts` (mock only under the gate; fail-loud without key),
  `tests/handoff/llmHandoff.test.ts` (template path, gate-before-call,
  footer/audit-id guarantees, facts passed to the model), plus 503 cases in
  `tests/risk/analyzeRoute.test.ts` and `tests/api/handoffRoute.test.ts`,
  and a mocked-LLM policy-pinning test in `tests/risk/pipeline.test.ts`.
- **Rewritten**: `phase4Routes`, `fullFlow` (Vitest + Playwright specs),
  `RiskAwareDemo.test` around analyze → gate → handoff; hardening/protected
  route suites now exercise approve validation + handoff auth.
- **Deleted**: CodeDiff, VCS, autonomy/sandbox/queue/worker suites.
- Verification: `npx prisma generate && npm run typecheck && npm run lint &&
  npm test && npm run build` all pass.

## 7. Known limitations

- **Model variance**: dimension scores and prose quality are
  provider/model-dependent. Tiers are then made deterministic (weighted
  score + policy pins), but two models can legitimately disagree on
  dimensions before pinning. No automatic retry on provider failure — a
  `502 AI_UPSTREAM_FAILED` surfaces immediately.
- **Single-call generation**: handoff Markdown is one completion (max 4096
  tokens); very large tasks may truncate. The enforced footer/guarantees
  still apply, but section completeness is best-effort.
- **Keyword policy pins** remain lexical (spec 02): a payments component
  that avoids all pinned keywords in title/domain/reasoning could escape the
  HIGH pin — the LLM's own dimensions are the second line of defence.
- **Mock templates are test fixtures**, not a product fallback: their
  descriptions/acceptance criteria are derived from the keyword templates
  and exist only to keep the suite deterministic offline.
- **Postgres-less local mode** (JSON file ledger/registry) remains a
  single-process demo store; production should use `DATABASE_URL`.
- `GITHUB_REPO`/`GITHUB_BASE_BRANCH` survive only as optional text labels in
  handoff-prompt project context; there is no GitHub integration.
