-- Phase 6: account columns for Auth.js (Credentials) users.
--
-- Additive only: the Phase 5 baseline migration (20261224000000_init) is left
-- untouched. Existing rows get NULL passwordHash/emailVerified and a
-- CURRENT_TIMESTAMP updatedAt. Column names mirror prisma/schema.prisma
-- (`passwordHash`, `emailVerified`, `updatedAt`).
--
-- Verify on a throwaway Postgres before production use:
--   npx prisma migrate deploy
--   npx prisma migrate diff --from-local-migrations prisma/migrations \
--     --to-schema-datamodel prisma/schema.prisma --script   (expect no output)

-- AlterTable
ALTER TABLE "User" ADD COLUMN "passwordHash" TEXT,
ADD COLUMN "emailVerified" TIMESTAMP(3),
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
