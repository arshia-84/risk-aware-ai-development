-- Phase P2: Security Reviewer request workflow + Inbox.
--
--   * New enum `ReviewRequestStatus` (PENDING | ACCEPTED | REJECTED | CANCELLED)
--     and table `ReviewRequest`: a project owner asks a named
--     security_reviewer/admin (by unique `User.username`) to become the
--     designated approver for the project's HIGH-risk tasks. `reviewerId` is
--     nullable until the addressed reviewer accepts/rejects, when it is
--     stamped with their id. `message` is the optional note (<= 1000 chars,
--     enforced by the API schema).
--   * New enum `NotificationKind` and table `Notification`: one lightweight
--     row per request event, addressed to one user; `readAt` drives the
--     inbox badge in the account header.
--
-- Hand-authored following Prisma's generated-SQL conventions (this sandbox
-- cannot download the schema-engine binary — see PHASE_6_NOTES.md §5).
-- Verify on a throwaway Postgres before production use:
--   npx prisma migrate deploy
--   npx prisma migrate diff --from-local-migrations prisma/migrations \
--     --to-schema-datamodel prisma/schema.prisma --script   (expect empty output)

-- CreateEnum
CREATE TYPE "ReviewRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('REVIEW_REQUEST_RECEIVED', 'REVIEW_REQUEST_ACCEPTED', 'REVIEW_REQUEST_REJECTED', 'REVIEW_REQUEST_CANCELLED');

-- CreateTable
CREATE TABLE "ReviewRequest" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "reviewerId" TEXT,
    "reviewerUsername" TEXT NOT NULL,
    "message" TEXT,
    "status" "ReviewRequestStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "ReviewRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "reviewRequestId" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewRequest_projectId_idx" ON "ReviewRequest"("projectId");

-- CreateIndex
CREATE INDEX "ReviewRequest_requesterId_idx" ON "ReviewRequest"("requesterId");

-- CreateIndex
CREATE INDEX "ReviewRequest_reviewerId_idx" ON "ReviewRequest"("reviewerId");

-- CreateIndex
CREATE INDEX "ReviewRequest_reviewerUsername_idx" ON "ReviewRequest"("reviewerUsername");

-- CreateIndex
CREATE INDEX "ReviewRequest_status_idx" ON "ReviewRequest"("status");

-- CreateIndex
CREATE INDEX "Notification_userId_idx" ON "Notification"("userId");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- AddForeignKey
ALTER TABLE "ReviewRequest" ADD CONSTRAINT "ReviewRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRequest" ADD CONSTRAINT "ReviewRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRequest" ADD CONSTRAINT "ReviewRequest_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_reviewRequestId_fkey" FOREIGN KEY ("reviewRequestId") REFERENCES "ReviewRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
