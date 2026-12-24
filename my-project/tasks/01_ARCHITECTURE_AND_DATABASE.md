# Task 01: System Architecture & PostgreSQL Schema

## Objective
Set up the foundational monorepo/app structure, PostgreSQL database schema via Prisma, Redis job queue, and Role-Based Access Control (RBAC).

## Tasks
- [ ] Initialize Next.js 15 + TypeScript + Tailwind CSS project with ESLint and Prettier.
- [ ] Configure `docker-compose.yml` with PostgreSQL 16 and Redis 7.
- [ ] Define Prisma schema (`prisma/schema.prisma`) with models:
  - `User` (`id`, `email`, `name`, `role`: `DEVELOPER | SECURITY_REVIEWER | ADMIN`)
  - `Project` (`id`, `name`, `description`, `repoUrl`, `overallRiskScore`, `status`, `ownerId`)
  - `TaskComponent` (`id`, `projectId`, `title`, `category`, `riskTier`: `LOW | MEDIUM | HIGH`, `riskScore`, `rationale`, `failureModes`, `recommendedMitigations`, `autonomyState`: `PENDING | RUNNING | BLOCKED_APPROVAL | APPROVED | REJECTED | COMPLETED | FAILED`, `generatedCode`, `testOutput`, `prUrl`)
  - `ApprovalAuditLog` (`id`, `taskId`, `reviewerId`, `decision`: `APPROVED | REJECTED`, `selectedMitigations`, `comment`, `createdAt`)
- [ ] Implement RBAC middleware verifying `SECURITY_REVIEWER` or `ADMIN` privileges on approval endpoints.
- [ ] Create seed script (`prisma/seed.ts`) with sample roles and a baseline project.
