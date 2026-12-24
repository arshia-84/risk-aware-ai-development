# Master Prompt: Build the Production MVP for "Risk-Aware AI Development"

## Role & Context
You are a Principal Full-Stack Software Architect and AI Systems Engineer. Build a complete, production-ready MVP web application for **Risk-Aware AI Development** (Slogan: *"Let AI Build. Let Risk Decide."*), you need to develop the demo file (risk_aware_ai_development_mvp.tsx)

Unlike a static UI prototype, this application must execute real requirement decomposition, deterministic + LLM-powered risk scoring, sandboxed code synthesis, automated verification testing, Git branch/PR generation, and cryptographic/RBAC human-in-the-loop approval gates.

## Core Philosophy
**"AI should not have unlimited autonomy. Its level of autonomy should depend on the risk of the task."**

## Tech Stack
- **Frontend:** Next.js 15 (App Router), React 19, TypeScript (strict), Tailwind CSS, Framer Motion, Monaco Editor (for live code diffs).
- **Backend & Orchestration:** Node.js / TypeScript API routes + BullMQ (Redis) background worker queue for async code synthesis and test runners.
- **Database & Auth:** PostgreSQL with Prisma ORM, NextAuth.js / Clerk (with Role-Based Access Control: `developer`, `security_reviewer`, `admin`).
- **AI & Static Analysis Engine:** OpenAI / Anthropic structured output API (JSON Schema enforced) + Tree-sitter / Semgrep AST rule checks for risk verification.
- **Execution Sandbox & VCS:** Docker-isolated ephemeral test runner + Octokit (GitHub API) for automated PR creation on Low-Risk tasks and draft/blocked PRs on High-Risk tasks.

## End-to-End Functional Requirements
1. **Project & Spec Ingestion:** Users input natural language PRDs, user stories, or connect a GitHub repository. The AI decomposes requirements into discrete engineering tasks with dependency graphs.
2. **Risk Classification Engine:**
   - Evaluates each task across 5 weighted dimensions: *Data Sensitivity, Authentication/AuthZ Impact, Financial/Billing Exposure, Infrastructure/Schema Mutation, External API Blast Radius*.
   - Computes a 0–100 composite risk score and assigns a tier (`LOW`, `MEDIUM`, `HIGH`) with explicit reasoning, failure modes, and required security controls.
   - Enforces deterministic policy overrides (e.g., any task touching payments, auth tokens, or RBAC is automatically pinned to `HIGH` regardless of LLM score).
3. **Tiered Autonomy Execution Pipeline:**
   - **LOW RISK (Full Autonomy):** AI generates code, writes unit/integration tests, runs them inside an isolated container, and opens a ready-to-merge GitHub PR.
   - **MEDIUM RISK (Assisted Autonomy):** AI generates implementation + security test suite, flags schema/validation diffs, and requires peer review before merge.
   - **HIGH RISK (Human-Gated):** Execution halts immediately before code generation or deployment. Task enters the **Human Approval Gate** with threat modeling, blast radius summary, and required mitigation checklist.
4. **Human Approval Gate & Audit Ledger:**
   - Only users with `security_reviewer` or `admin` roles can approve High-Risk tasks.
   - Approvals require selecting a mitigation strategy and signing an immutable audit log entry (timestamp, user ID, rationale, risk snapshot).
   - Once approved, the task unlocks in the queue and executes under strict guardrail prompts.

## Deliverable Expectations
Implement clean modular architecture, full TypeScript types, database migrations, environment variable templates (`.env.example`), unit/integration tests, and a Docker Compose setup for local one-command startup.
