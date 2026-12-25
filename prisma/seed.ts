// Seed script (Phase 6): one admin and one security reviewer, each with a bcrypt
// password hash, plus the sample project. Sign-in uses these accounts.
//
// !!! DEV-ONLY DEFAULT PASSWORDS !!!
//   admin@example.com     Admin-dev-2026!     (role: admin)
//   reviewer@example.com  Reviewer-dev-2026!  (role: security_reviewer)
// These defaults exist only for local development and the e2e suite. Outside
// NODE_ENV=production they are used when the matching env var is unset (with a
// warning). In production the seed REFUSES to run unless both
// SEED_ADMIN_PASSWORD and SEED_REVIEWER_PASSWORD are set (min 12 characters).
//
// Re-running the seed resets the passwords of these two accounts to the value in
// effect (default or env). Developer accounts are not seeded: people sign up as
// `developer` through /signup.

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/auth/password";

const prisma = new PrismaClient();

const DEV_DEFAULT_ADMIN_PASSWORD = "Admin-dev-2026!";
const DEV_DEFAULT_REVIEWER_PASSWORD = "Reviewer-dev-2026!";
const PRODUCTION_MIN_PASSWORD_LENGTH = 12;

function resolveSeedPassword(envName: string, devDefault: string, accountLabel: string): string {
  const fromEnv = process.env[envName]?.trim();
  if (process.env.NODE_ENV === "production") {
    if (!fromEnv || fromEnv.length < PRODUCTION_MIN_PASSWORD_LENGTH) {
      throw new Error(
        `Refusing to seed ${accountLabel} in production: set ${envName} (>= ${PRODUCTION_MIN_PASSWORD_LENGTH} characters). Default dev passwords are never used in production.`,
      );
    }
    return fromEnv;
  }
  if (fromEnv) return fromEnv;
  console.warn(`[seed] ${accountLabel}: using the documented DEV-ONLY default password (set ${envName} to override).`);
  return devDefault;
}

async function main() {
  const adminPassword = resolveSeedPassword("SEED_ADMIN_PASSWORD", DEV_DEFAULT_ADMIN_PASSWORD, "admin@example.com");
  const reviewerPassword = resolveSeedPassword(
    "SEED_REVIEWER_PASSWORD",
    DEV_DEFAULT_REVIEWER_PASSWORD,
    "reviewer@example.com",
  );

  // One admin and one security_reviewer so the Human Approval Gate can be
  // exercised locally (spec task 01 seed script).
  const admin = await prisma.user.upsert({
    where: { email: "admin@example.com" },
    update: { passwordHash: await hashPassword(adminPassword) },
    create: {
      email: "admin@example.com",
      name: "Admin User",
      role: "admin",
      passwordHash: await hashPassword(adminPassword),
    },
  });

  const reviewer = await prisma.user.upsert({
    where: { email: "reviewer@example.com" },
    update: { passwordHash: await hashPassword(reviewerPassword) },
    create: {
      email: "reviewer@example.com",
      name: "Security Reviewer",
      role: "security_reviewer",
      passwordHash: await hashPassword(reviewerPassword),
    },
  });

  // One sample project (spec task 01).
  const project = await prisma.project.upsert({
    where: { id: "seed-project-1" },
    update: {},
    create: {
      id: "seed-project-1",
      name: "Sample Project Management App",
      description: "Seed project used for local development of the Risk-Aware AI Development MVP.",
      ownerId: admin.id,
    },
  });

  console.log("Seed complete:", {
    admin: admin.id,
    reviewer: reviewer.id,
    project: project.id,
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
