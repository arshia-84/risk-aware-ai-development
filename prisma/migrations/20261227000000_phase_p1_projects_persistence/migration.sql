-- Phase P1: Projects & Persistence hardening.
--
--   * `User`: add nullable `username` with a unique index (required for new
--     signups — the signup form collects it — nullable so rows created before
--     this migration stay valid). Existing accounts keep NULL until an admin
--     sets a handle; seeded accounts get `admin` / `reviewer` from prisma/seed.ts.
--   * `Project`: add the analysis lifecycle — `analysisStatus`
--     (PENDING | ANALYZED | FAILED) and `analyzedAt`. Existing projects that
--     already have TaskComponents are backfilled to ANALYZED with
--     `analyzedAt = updatedAt`, so a deployed database does not start offering
--     "Analyze" on projects that were already analyzed.
--   * `TaskComponent`: add the cached handoff prompt
--     (`handoffPrompt`, `handoffGeneratedAt`). Generated on first request and
--     served from the column afterwards — never regenerated implicitly.
--
-- Hand-authored following Prisma's generated-SQL conventions (this sandbox
-- cannot download the schema-engine binary — see PHASE_6_NOTES.md §5).
-- Verify on a throwaway Postgres before production use:
--   npx prisma migrate deploy
--   npx prisma migrate diff --from-local-migrations prisma/migrations \
--     --to-schema-datamodel prisma/schema.prisma --script   (expect empty output)

-- CreateEnum
CREATE TYPE "AnalysisStatus" AS ENUM ('PENDING', 'ANALYZED', 'FAILED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "username" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- AlterTable
ALTER TABLE "Project" ADD COLUMN "analysisStatus" "AnalysisStatus" NOT NULL DEFAULT 'PENDING';
ALTER TABLE "Project" ADD COLUMN "analyzedAt" TIMESTAMP(3);

-- Backfill: a project that already carries TaskComponents was analyzed by the
-- pre-P1 code, so mark it ANALYZED instead of leaving it as a re-analyzable draft.
UPDATE "Project"
SET "analysisStatus" = 'ANALYZED',
    "analyzedAt" = "updatedAt"
WHERE EXISTS (
  SELECT 1 FROM "TaskComponent" WHERE "TaskComponent"."projectId" = "Project"."id"
);

-- AlterTable
ALTER TABLE "TaskComponent" ADD COLUMN "handoffPrompt" TEXT;
ALTER TABLE "TaskComponent" ADD COLUMN "handoffGeneratedAt" TIMESTAMP(3);
