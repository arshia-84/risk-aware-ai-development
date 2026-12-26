-- Phase 7: dashboard project persistence.
--
--   * `Project`: add `updatedAt`; drop the unused Phase 0 columns `repoUrl`,
--     `overallRiskScore` and `status` (overall score / display status are
--     derived from the project's TaskComponents at read time).
--   * `ApprovalAuditLog`: rename `actorId` -> `actorUserId` (the acting User),
--     and add a nullable `projectId` FK so audit rows are tied to a project
--     in the database itself, not only inside the `riskSnapshot` JSON.
--     Existing rows are backfilled from `riskSnapshot ->> 'projectId'` when
--     the referenced project exists; rows whose project does not exist keep
--     NULL (the snapshot still carries the id, and reads fall back to it).
--
-- Hand-authored following Prisma's generated-SQL conventions (this sandbox
-- cannot download the schema-engine binary — see PHASE_6_NOTES.md §5).
-- Verify on a throwaway Postgres before production use:
--   npx prisma migrate deploy
--   npx prisma migrate diff --from-local-migrations prisma/migrations \
--     --to-schema-datamodel prisma/schema.prisma --script   (expect empty output)

-- DropForeignKey
ALTER TABLE "ApprovalAuditLog" DROP CONSTRAINT "ApprovalAuditLog_actorId_fkey";

-- DropColumn
ALTER TABLE "Project" DROP COLUMN "overallRiskScore",
DROP COLUMN "repoUrl",
DROP COLUMN "status";

-- AlterTable
ALTER TABLE "Project" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "ApprovalAuditLog" RENAME COLUMN "actorId" TO "actorUserId";
ALTER TABLE "ApprovalAuditLog" ADD COLUMN "projectId" TEXT;

-- Backfill projectId from the risk snapshot for pre-Phase-7 rows.
UPDATE "ApprovalAuditLog"
SET "projectId" = "riskSnapshot" ->> 'projectId'
WHERE "riskSnapshot" ->> 'projectId' IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "Project" WHERE "Project"."id" = "ApprovalAuditLog"."riskSnapshot" ->> 'projectId'
  );

-- DropIndex
DROP INDEX "ApprovalAuditLog_actorId_idx";

-- CreateIndex
CREATE INDEX "ApprovalAuditLog_projectId_idx" ON "ApprovalAuditLog"("projectId");

-- CreateIndex
CREATE INDEX "ApprovalAuditLog_actorUserId_idx" ON "ApprovalAuditLog"("actorUserId");

-- AddForeignKey
ALTER TABLE "ApprovalAuditLog" ADD CONSTRAINT "ApprovalAuditLog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalAuditLog" ADD CONSTRAINT "ApprovalAuditLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
