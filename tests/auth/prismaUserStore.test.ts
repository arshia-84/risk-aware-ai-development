// Prisma-backed account store against a mocked PrismaClient (Cloudflare fix).
//
// The fake client below implements exactly the `user` delegate surface that
// `lib/auth/userStore.ts` uses, including PostgreSQL's unique-email
// constraint surfacing as Prisma error code P2002 — so signup/login behavior
// is exercised end-to-end (bcryptjs hashing included) without a live Neon
// database. The last block verifies `getAccountRepository` discovery is wired
// through the centralized factory in `lib/prisma.ts` (mocked there).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as signupPost } from "@/app/api/auth/signup/route";
import { createAccount, EmailTakenError, UsernameTakenError } from "@lib/auth/accounts";
import { authorizeCredentials } from "@lib/auth/credentials";
import { hashPassword } from "@lib/auth/password";
import {
  createPrismaAccountRepository,
  setAccountRepositoryForTests,
  type PrismaUserClient,
} from "@lib/auth/userStore";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { jsonRequest } from "../governance/helpers";

interface FakeUserRow {
  id: string;
  email: string;
  username: string | null;
  name: string | null;
  passwordHash: string | null;
  role: string;
}

function createFakePrismaUserClient(initial: FakeUserRow[] = []) {
  const rows = [...initial];
  let sequence = 0;
  const client: PrismaUserClient = {
    user: {
      async findUnique(args) {
        const where = args.where as { email?: string; username?: string };
        if (typeof where.username === "string") {
          return rows.find((row) => row.username === where.username) ?? null;
        }
        return rows.find((row) => row.email === where.email) ?? null;
      },
      async create(args) {
        if (rows.some((row) => row.email === args.data.email)) {
          throw Object.assign(new Error("Unique constraint failed on the fields: (`email`)"), {
            code: "P2002",
            meta: { target: ["email"] },
          });
        }
        if (args.data.username && rows.some((row) => row.username === args.data.username)) {
          throw Object.assign(new Error("Unique constraint failed on the fields: (`username`)"), {
            code: "P2002",
            meta: { target: ["username"] },
          });
        }
        sequence += 1;
        const row: FakeUserRow = {
          id: `user_db_${sequence}`,
          email: args.data.email,
          username: args.data.username,
          name: args.data.name,
          passwordHash: args.data.passwordHash,
          role: args.data.role,
        };
        rows.push(row);
        return row;
      },
    },
  };
  return { client, rows };
}

describe("createPrismaAccountRepository (mocked PrismaClient)", () => {
  it("createAccount persists through user.create with a bcryptjs hash and returns only public fields", async () => {
    const { client, rows } = createFakePrismaUserClient();
    const repository = createPrismaAccountRepository(client);

    const user = await createAccount(
      { email: "  Developer@Example.com ", username: "Developer", password: "a-long-password", name: "Dev" },
      repository,
    );

    expect(user).toEqual({
      id: expect.any(String),
      email: "developer@example.com",
      username: "developer",
      name: "Dev",
      role: "developer",
    });
    expect(JSON.stringify(user)).not.toContain("passwordHash");
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe("developer@example.com");
    expect(rows[0].username).toBe("developer");
    expect(rows[0].passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(rows[0].passwordHash).not.toBe("a-long-password");
  });

  it("findByEmail returns the parsed row, and null for an unknown email", async () => {
    const { client } = createFakePrismaUserClient([
      {
        id: "user_1",
        email: "known@example.com",
        username: "known",
        name: "Known",
        passwordHash: "$2b$12$storedhash",
        role: "developer",
      },
    ]);
    const repository = createPrismaAccountRepository(client);

    await expect(repository.findByEmail("known@example.com")).resolves.toEqual({
      id: "user_1",
      email: "known@example.com",
      username: "known",
      name: "Known",
      role: "developer",
      passwordHash: "$2b$12$storedhash",
    });
    await expect(repository.findByEmail("missing@example.com")).resolves.toBeNull();
    await expect(repository.findByUsername?.("known")).resolves.toMatchObject({ email: "known@example.com" });
    await expect(repository.findByUsername?.("nobody")).resolves.toBeNull();
  });

  it("maps a Prisma P2002 unique violation to EmailTakenError (race-safe)", async () => {
    const { client } = createFakePrismaUserClient();
    const repository = createPrismaAccountRepository(client);

    await repository.create({
      email: "dup@example.com",
      username: "dup",
      name: null,
      passwordHash: await hashPassword("a-long-password"),
      role: "developer",
    });
    await expect(
      repository.create({
        email: "dup@example.com",
        username: "dup-two",
        name: null,
        passwordHash: await hashPassword("another-password"),
        role: "developer",
      }),
    ).rejects.toBeInstanceOf(EmailTakenError);
  });

  it("maps a P2002 on `username` to UsernameTakenError (Phase P1)", async () => {
    const { client } = createFakePrismaUserClient();
    const repository = createPrismaAccountRepository(client);

    await repository.create({
      email: "one@example.com",
      username: "taken-handle",
      name: null,
      passwordHash: await hashPassword("a-long-password"),
      role: "developer",
    });
    await expect(
      repository.create({
        email: "two@example.com",
        username: "taken-handle",
        name: null,
        passwordHash: await hashPassword("another-password"),
        role: "developer",
      }),
    ).rejects.toBeInstanceOf(UsernameTakenError);
  });
});

describe("login against the Prisma-backed repository (mocked PrismaClient)", () => {
  it("authorizeCredentials accepts the seeded-format bcrypt hash and rejects wrong/unknown credentials", async () => {
    const { client } = createFakePrismaUserClient([
      {
        id: "user_seed_1",
        email: "reviewer@example.com",
        username: "reviewer",
        name: "Security Reviewer",
        passwordHash: await hashPassword("Reviewer-dev-2026!"),
        role: "security_reviewer",
      },
    ]);
    const repository = createPrismaAccountRepository(client);

    await expect(
      authorizeCredentials({ email: "reviewer@example.com", password: "Reviewer-dev-2026!" }, repository),
    ).resolves.toEqual({
      id: "user_seed_1",
      email: "reviewer@example.com",
      // Phase P2: username rides along into the session/JWT.
      username: "reviewer",
      name: "Security Reviewer",
      role: "security_reviewer",
    });
    await expect(
      authorizeCredentials({ email: "reviewer@example.com", password: "wrong-password" }, repository),
    ).resolves.toBeNull();
    await expect(
      authorizeCredentials({ email: "nobody@example.com", password: "whatever-123" }, repository),
    ).resolves.toBeNull();
  });
});

describe("POST /api/auth/signup with a mocked Prisma client", () => {
  beforeEach(async () => {
    await resetRateLimitsForTests();
  });

  afterEach(() => {
    setAccountRepositoryForTests(undefined);
  });

  it("creates the account through the Prisma-backed repository (201, bcrypt hash stored, nothing leaked)", async () => {
    const { client, rows } = createFakePrismaUserClient();
    setAccountRepositoryForTests(createPrismaAccountRepository(client));

    const response = await signupPost(
      jsonRequest("http://localhost/api/auth/signup", {
        email: "via-prisma@example.com",
        username: "via-prisma",
        password: "a-long-password",
      }),
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      user: {
        id: expect.any(String),
        email: "via-prisma@example.com",
        username: "via-prisma",
        name: null,
        role: "developer",
      },
    });
    expect(JSON.stringify(body)).not.toContain("passwordHash");
    expect(rows).toHaveLength(1);
    expect(rows[0].passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
  });
});

describe("getAccountRepository wiring through the centralized factory", () => {
  it("discovers the Prisma-backed repository via lib/prisma.ts when DATABASE_URL is set", async () => {
    const { client } = createFakePrismaUserClient([
      {
        id: "user_wire_1",
        email: "wired@example.com",
        username: "wired",
        name: "Wired",
        passwordHash: await hashPassword("a-long-password"),
        role: "developer",
      },
    ]);
    const getPrismaClient = vi.fn(() => client);

    vi.resetModules();
    vi.doMock("@lib/prisma", () => ({
      getPrismaClient,
      createPrismaClient: vi.fn(),
      disconnectPrismaClient: vi.fn(async () => undefined),
    }));
    vi.stubEnv("DATABASE_URL", "postgresql://user:pass@ep-wired-pooler.aws.neon.tech/db?sslmode=require");
    try {
      const { getAccountRepository, setAccountRepositoryForTests } = await import("@lib/auth/userStore");
      setAccountRepositoryForTests(undefined);

      const repository = await getAccountRepository();
      expect(repository).not.toBeNull();
      expect(getPrismaClient).toHaveBeenCalledTimes(1);

      const found = await repository!.findByEmail("wired@example.com");
      expect(found?.id).toBe("user_wire_1");
      expect(found?.role).toBe("developer");
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock("@lib/prisma");
      vi.resetModules();
    }
  });

  it("fails closed to null when DATABASE_URL is unset, without touching the factory", async () => {
    const getPrismaClient = vi.fn(() => {
      throw new Error("must not be called");
    });

    vi.resetModules();
    vi.doMock("@lib/prisma", () => ({ getPrismaClient }));
    vi.stubEnv("DATABASE_URL", "");
    try {
      const { getAccountRepository, setAccountRepositoryForTests } = await import("@lib/auth/userStore");
      setAccountRepositoryForTests(undefined);

      await expect(getAccountRepository()).resolves.toBeNull();
      expect(getPrismaClient).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock("@lib/prisma");
      vi.resetModules();
    }
  });
});
