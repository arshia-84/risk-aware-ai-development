// Seed script (Phase 6 + 7): one admin and one security reviewer, each with a
// bcrypt password hash, plus one demo Project per seeded user (Phase 7) with a
// few TaskComponents each, so `/dashboard` is not empty on first run.
// Sign-in uses these accounts.
//
// !!! DEV-ONLY DEFAULT PASSWORDS !!!
//   admin     admin@example.com     Admin-dev-2026!     (role: admin)
//   reviewer  reviewer@example.com  Reviewer-dev-2026!  (role: security_reviewer)
// Phase P1: every account gets a unique `username` (required for new signups).
// These defaults exist only for local development and the e2e suite. Outside
// NODE_ENV=production they are used when the matching env var is unset (with a
// warning). In production the seed REFUSES to run unless both
// SEED_ADMIN_PASSWORD and SEED_REVIEWER_PASSWORD are set (min 12 characters).
//
// Re-running the seed resets the passwords of these two accounts to the value in
// effect (default or env). Developer accounts are not seeded: people sign up as
// `developer` through /signup.

import { createPrismaClient } from "../lib/prisma";
import { hashPassword } from "../lib/auth/password";

// Prefer the direct (unpooled) connection for seeding: the pooled endpoint is
// meant for short application queries, not bulk writes.
const prisma = createPrismaClient(process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL?.trim() || "");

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
    update: { passwordHash: await hashPassword(adminPassword), username: "admin" },
    create: {
      email: "admin@example.com",
      username: "admin",
      name: "Admin User",
      role: "admin",
      passwordHash: await hashPassword(adminPassword),
    },
  });

  const reviewer = await prisma.user.upsert({
    where: { email: "reviewer@example.com" },
    update: { passwordHash: await hashPassword(reviewerPassword), username: "reviewer" },
    create: {
      email: "reviewer@example.com",
      username: "reviewer",
      name: "Security Reviewer",
      role: "security_reviewer",
      passwordHash: await hashPassword(reviewerPassword),
    },
  });

  // Phase 7: one demo project per seeded user, each with a few task
  // components (one per risk tier) so the dashboard and the handoff flow
  // have data on first run. Task ids are deterministic and prefixed per
  // project so re-running the seed is idempotent.
  const seedComponents = (projectId: string, prefix: string) => [
    {
      id: `${prefix}-authentication`,
      projectId,
      title: "Authentication",
      category: "SECURITY",
      riskLevel: "HIGH" as const,
      riskScore: 88,
      status: "BLOCKED_APPROVAL" as const,
      dimensions: {
        dataSensitivity: 75,
        authAuthzImpact: 92,
        financialBillingExposure: 20,
        infraSchemaMutation: 45,
        externalApiBlastRadius: 40,
      },
      reasoning:
        "Auth flaws compromise every user account simultaneously; AI-generated token or cookie logic carries high cryptographic risk.",
      failureModes: "Weak session TTLs, missing HttpOnly/SameSite flags, or broken refresh-token rotation.",
      mitigations: JSON.stringify([
        "Argon2id/bcrypt hashing & short-lived access tokens",
        "HttpOnly, Secure, SameSite=Lax cookies + MFA review",
      ]),
    },
    {
      id: `${prefix}-profile-crud`,
      projectId,
      title: "Profile CRUD",
      category: "CRUD",
      riskLevel: "MEDIUM" as const,
      riskScore: 57,
      status: "PENDING" as const,
      dimensions: {
        dataSensitivity: 55,
        authAuthzImpact: 60,
        financialBillingExposure: 10,
        infraSchemaMutation: 35,
        externalApiBlastRadius: 30,
      },
      reasoning: "Profile endpoints expose user data behind authorization checks that must be verified per route.",
      failureModes: "IDOR on profile update/delete, or missing input validation on profile fields.",
      mitigations: JSON.stringify([
        "Rate limiting",
        "Input validation & boundary enforcement",
        "Centralized permission matrix + IDOR test suite",
      ]),
    },
    {
      id: `${prefix}-docs-page`,
      projectId,
      title: "Docs page",
      category: "UI",
      riskLevel: "LOW" as const,
      riskScore: 18,
      status: "PENDING" as const,
      dimensions: {
        dataSensitivity: 5,
        authAuthzImpact: 10,
        financialBillingExposure: 0,
        infraSchemaMutation: 15,
        externalApiBlastRadius: 25,
      },
      reasoning: "Static documentation page with no user data or privileged behavior.",
      failureModes: "Accidentally publishing internal endpoint details in the public docs.",
      mitigations: JSON.stringify(["Input validation & boundary enforcement"]),
    },
  ];

  // Phase P1: seeded projects are already analyzed (analysisStatus ANALYZED +
  // analyzedAt), so the dashboard disables "Analyze" for them instead of
  // offering a re-run.
  const seededAt = new Date();
  const adminProject = await prisma.project.upsert({
    where: { id: "seed-project-1" },
    update: {
      name: "Sample Project Management App",
      description: "Seed project used for local development of the Risk-Aware AI Development MVP.",
      analysisStatus: "ANALYZED",
      analyzedAt: seededAt,
    },
    create: {
      id: "seed-project-1",
      name: "Sample Project Management App",
      description: "Seed project used for local development of the Risk-Aware AI Development MVP.",
      ownerId: admin.id,
      analysisStatus: "ANALYZED",
      analyzedAt: seededAt,
    },
  });

  const reviewerProject = await prisma.project.upsert({
    where: { id: "seed-project-2" },
    update: {
      name: "Security Review Workspace",
      description: "Seed project for the security reviewer account, used to exercise the Human Approval Gate.",
      analysisStatus: "ANALYZED",
      analyzedAt: seededAt,
    },
    create: {
      id: "seed-project-2",
      name: "Security Review Workspace",
      description: "Seed project for the security reviewer account, used to exercise the Human Approval Gate.",
      ownerId: reviewer.id,
      analysisStatus: "ANALYZED",
      analyzedAt: seededAt,
    },
  });

  for (const component of [
    ...seedComponents(adminProject.id, "seed-admin"),
    ...seedComponents(reviewerProject.id, "seed-reviewer"),
  ]) {
    await prisma.taskComponent.upsert({
      where: { id: component.id },
      update: component,
      create: component,
    });
  }

  console.log("Seed complete:", {
    admin: admin.id,
    reviewer: reviewer.id,
    projects: [adminProject.id, reviewerProject.id],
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
