import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // One admin and one security_reviewer so the Human Approval Gate can be
  // exercised locally (spec task 01 seed script).
  const admin = await prisma.user.upsert({
    where: { email: "admin@example.com" },
    update: {},
    create: {
      email: "admin@example.com",
      name: "Admin User",
      role: "admin",
    },
  });

  const reviewer = await prisma.user.upsert({
    where: { email: "reviewer@example.com" },
    update: {},
    create: {
      email: "reviewer@example.com",
      name: "Security Reviewer",
      role: "security_reviewer",
    },
  });

  // One sample project (spec task 01).
  const project = await prisma.project.upsert({
    where: { id: "seed-project-1" },
    update: {},
    create: {
      id: "seed-project-1",
      name: "Sample Project Management App",
      description:
        "Seed project used for local development of the Risk-Aware AI Development MVP.",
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
