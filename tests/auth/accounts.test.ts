import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { authenticate, createAccount, EmailTakenError, SIGNUP_ROLE } from "@lib/auth/accounts";
import { hashPassword, verifyPassword } from "@lib/auth/password";
import { createMemoryAccountRepository } from "@lib/auth/userStore";
import { loginSchema, signupSchema } from "@lib/auth/validation";
import { authorizeCredentials } from "@lib/auth/credentials";

const PASSWORD = "correct-horse-battery";

describe("signup: createAccount", () => {
  it("creates a developer account and stores a bcrypt hash, never the password", async () => {
    const repo = createMemoryAccountRepository();
    const user = await createAccount({ email: "New.Dev@Example.com", password: PASSWORD, name: "New Dev" }, repo);

    expect(user).toEqual({ id: expect.any(String), email: "new.dev@example.com", name: "New Dev", role: "developer" });
    expect(SIGNUP_ROLE).toBe("developer");
    expect(user).not.toHaveProperty("passwordHash");

    const stored = repo.records[0];
    expect(stored.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(stored.passwordHash).not.toContain(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, stored.passwordHash!)).toBe(true);
  });

  it("stores a null name when none is given", async () => {
    const repo = createMemoryAccountRepository();
    const user = await createAccount({ email: "a@example.com", password: PASSWORD }, repo);
    expect(user.name).toBeNull();
  });

  it("rejects a duplicate email with EmailTakenError and creates nothing new", async () => {
    const repo = createMemoryAccountRepository();
    await createAccount({ email: "dup@example.com", password: PASSWORD }, repo);
    await expect(createAccount({ email: "DUP@example.com", password: "another-password" }, repo)).rejects.toBeInstanceOf(
      EmailTakenError,
    );
    expect(repo.records).toHaveLength(1);
  });
});

describe("login: authenticate", () => {
  it("returns the public account for the right password (email is case-insensitive)", async () => {
    const repo = createMemoryAccountRepository();
    await createAccount({ email: "login@example.com", password: PASSWORD }, repo);
    const account = await authenticate("LOGIN@example.com", PASSWORD, repo);
    expect(account).toMatchObject({ email: "login@example.com", role: "developer" });
    expect(account).not.toHaveProperty("passwordHash");
  });

  it("returns null for a wrong password, an unknown email, or an account without a hash", async () => {
    const repo = createMemoryAccountRepository([
      { id: "legacy", email: "legacy@example.com", name: null, role: "admin", passwordHash: null },
    ]);
    await createAccount({ email: "user@example.com", password: PASSWORD }, repo);

    expect(await authenticate("user@example.com", "wrong-password-1", repo)).toBeNull();
    expect(await authenticate("nobody@example.com", PASSWORD, repo)).toBeNull();
    expect(await authenticate("legacy@example.com", PASSWORD, repo)).toBeNull();
  });

  it("authorizeCredentials returns an Auth.js user object, or null when no database is configured", async () => {
    const repo = createMemoryAccountRepository();
    await createAccount({ email: "sess@example.com", password: PASSWORD, name: "Sess" }, repo);

    const user = await authorizeCredentials({ email: "sess@example.com", password: PASSWORD }, repo);
    expect(user).toEqual({ id: expect.any(String), email: "sess@example.com", name: "Sess", role: "developer" });

    expect(await authorizeCredentials({ email: "sess@example.com", password: PASSWORD }, null)).toBeNull();
    expect(await authorizeCredentials({ email: "x" }, repo)).toBeNull();
  });
});

describe("password hashing", () => {
  it("verifies a hash and rejects a malformed stored hash without throwing", async () => {
    const hash = await hashPassword(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword("nope-nope-nope", hash)).toBe(false);
    expect(await verifyPassword(PASSWORD, "not-a-bcrypt-hash")).toBe(false);
  });
});

describe("validation (shared client + server schema)", () => {
  it("accepts a valid signup and normalises the email", () => {
    const parsed = signupSchema.parse({ email: "  Dev@Example.COM ", password: "12345678", name: "  " });
    expect(parsed).toEqual({ email: "dev@example.com", password: "12345678", name: undefined });
  });

  it("rejects a malformed email", () => {
    const result = signupSchema.safeParse({ email: "not-an-email", password: PASSWORD });
    expect(result.success).toBe(false);
  });

  it("requires a password of at least 8 characters", () => {
    const result = signupSchema.safeParse({ email: "a@example.com", password: "1234567" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toMatch(/at least 8/);
  });

  it("rejects passwords over the 72-byte bcrypt limit instead of truncating", () => {
    const result = signupSchema.safeParse({ email: "a@example.com", password: "é".repeat(40) });
    expect(result.success).toBe(false);
  });

  it("login only requires a non-empty password (legacy-length tolerant)", () => {
    expect(loginSchema.safeParse({ email: "a@example.com", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@example.com", password: "" }).success).toBe(false);
  });
});
