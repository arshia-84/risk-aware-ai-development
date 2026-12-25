import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { POST as signupPost } from "@/app/api/auth/signup/route";
import { setAccountRepositoryForTests, createMemoryAccountRepository } from "@lib/auth/userStore";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";
import { jsonRequest } from "../governance/helpers";

const URL = "http://localhost/api/auth/signup";

beforeEach(async () => {
  await resetRateLimitsForTests();
});

afterEach(() => {
  setAccountRepositoryForTests(undefined);
});

describe("POST /api/auth/signup", () => {
  it("creates a developer account, hashes the password, and returns no secret material", async () => {
    const repo = createMemoryAccountRepository();
    setAccountRepositoryForTests(repo);

    const response = await signupPost(jsonRequest(URL, { email: "new@example.com", password: "a-long-password", name: "New" }));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      user: { id: expect.any(String), email: "new@example.com", name: "New", role: "developer" },
    });
    expect(JSON.stringify(body)).not.toContain("passwordHash");

    expect(repo.records).toHaveLength(1);
    expect(repo.records[0].passwordHash).not.toBe("a-long-password");
    expect(await bcrypt.compare("a-long-password", repo.records[0].passwordHash!)).toBe(true);
  });

  it("returns 400 INVALID_INPUT with field issues for a short password", async () => {
    setAccountRepositoryForTests(createMemoryAccountRepository());
    const response = await signupPost(jsonRequest(URL, { email: "a@example.com", password: "short" }));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("INVALID_INPUT");
    expect(body.issues.join(" ")).toMatch(/password/);
  });

  it("returns 400 for malformed JSON", async () => {
    setAccountRepositoryForTests(createMemoryAccountRepository());
    const response = await signupPost(jsonRequest(URL, "{not-json"));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("INVALID_JSON");
  });

  it("returns 409 EMAIL_TAKEN for a duplicate email", async () => {
    const repo = createMemoryAccountRepository();
    setAccountRepositoryForTests(repo);
    await signupPost(jsonRequest(URL, { email: "dup@example.com", password: "a-long-password" }));
    const second = await signupPost(jsonRequest(URL, { email: "dup@example.com", password: "another-password" }));
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe("EMAIL_TAKEN");
    expect(repo.records).toHaveLength(1);
  });

  it("returns 503 AUTH_STORE_UNAVAILABLE when no database is configured", async () => {
    setAccountRepositoryForTests(null);
    const response = await signupPost(jsonRequest(URL, { email: "a@example.com", password: "a-long-password" }));
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("AUTH_STORE_UNAVAILABLE");
  });
});
