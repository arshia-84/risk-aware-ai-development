# Task 06: Security Hardening, Testing & Deployment

## Objective
Verify end-to-end reliability, sandbox safety, and deploy the MVP.

## Tasks
- [ ] Write Playwright E2E test covering the full 5-step flow: *Input Spec -> Analyze -> Start Dev -> Verify High-Risk Block -> Approve as Reviewer -> Verify Completion*.
- [ ] Write unit tests for `policyEngine.ts` ensuring payment/auth tasks can never bypass the High-Risk gate.
- [ ] Configure rate limiting on AI analysis and sandbox execution routes.
- [ ] Create `.env.example` documenting `DATABASE_URL`, `REDIS_URL`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, and `NEXTAUTH_SECRET`.
- [ ] Deploy web app to Vercel/Render and worker + Redis + Postgres to Railway/Fly.io.
