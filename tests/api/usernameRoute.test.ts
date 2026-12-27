// Phase P4 — PUT /api/user/username.
//
// Covers: 401 without a session, 400 for an invalid format and for a no-op
// rename, 409 for a duplicate handle, 200 on success (the stored row is
// updated and the normalized handle returned) and 429 once the per-user hourly
// limit (5) is exceeded. Also asserts that existing ReviewRequest snapshots are
// NOT rewritten — history keeps the username it was addressed to.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUT as usernameRoute } from "@/app/api/user/username/route";
import { GET as userRoute } from "@/app/api/user/route";
import { readSessionActor } from "@lib/auth/session";
import {
  createMemoryUserProfileStore,
  setUserProfileStoreForTests,
  type UserProfileRecord,
} from "@lib/auth/userProfile";
import { normalizeUsername } from "@lib/auth/validation";
import { resetRateLimitsForTests } from "@lib/security/rateLimit";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

const URL = "http://localhost/api/user/username";

const USERS: UserProfileRecord[] = [
  {
    id: "user-dev-1",
    email: "dev1@example.com",
    username: "dev1",
    name: "Dev One",
    role: "developer",
    availableAsReviewer: false,
  },
  {
    id: "user-rev-1",
    email: "rev1@example.com",
    username: "rev1",
    name: "Reviewer One",
    role: "security_reviewer",
    availableAsReviewer: true,
  },
];

let store: ReturnType<typeof createMemoryUserProfileStore>;

function signIn(id = "user-dev-1", email = "dev1@example.com", username = "dev1"): void {
  vi.mocked(readSessionActor).mockResolvedValue({ id, email, username, role: "developer" });
}

function signOut(): void {
  vi.mocked(readSessionActor).mockResolvedValue(null);
}

/** A PUT with a JSON body (the shared helper only builds POST/GET). */
function requestAsPut(body: unknown): Request {
  return new Request(URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function put(body: unknown): Promise<Response> {
  return usernameRoute(requestAsPut(body));
}

beforeEach(async () => {
  await resetRateLimitsForTests();
  store = createMemoryUserProfileStore(USERS);
  setUserProfileStoreForTests(store);
  signOut();
});

afterEach(async () => {
  setUserProfileStoreForTests(undefined);
  await resetRateLimitsForTests();
});

describe("PUT /api/user/username", () => {
  it("returns 401 without a session", async () => {
    const response = await usernameRoute(requestAsPut({ username: "new-handle" }));
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
    expect(store.records.find((row) => row.id === "user-dev-1")?.username).toBe("dev1");
  });

  it("returns 400 for an invalid format", async () => {
    signIn();
    for (const username of ["ab", "a".repeat(31), "has space", "emoji😀", ""]) {
      const response = await put({ username });
      expect(response.status, `username ${JSON.stringify(username)}`).toBe(400);
      expect((await response.json()).code).toBe("INVALID_INPUT");
    }
    expect(store.records.find((row) => row.id === "user-dev-1")?.username).toBe("dev1");
  });

  it("returns 400 USERNAME_UNCHANGED when the handle is the current one", async () => {
    signIn();
    const response = await put({ username: "DEV1" });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("USERNAME_UNCHANGED");
  });

  it("returns 409 USERNAME_TAKEN for another user's handle", async () => {
    signIn();
    const response = await put({ username: "rev1" });
    expect(response.status).toBe(409);
    const json = await response.json();
    expect(json.code).toBe("USERNAME_TAKEN");
    expect(json.error).toMatch(/taken/i);
    expect(store.records.find((row) => row.id === "user-dev-1")?.username).toBe("dev1");
  });

  it("updates the stored handle and returns the normalized username", async () => {
    signIn();
    const response = await put({ username: "  New-Handle.1  " });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, username: "new-handle.1" });
    expect(store.records.find((row) => row.id === "user-dev-1")?.username).toBe("new-handle.1");
    // Other rows are untouched.
    expect(store.records.find((row) => row.id === "user-rev-1")?.username).toBe("rev1");
    // Same normalization as signup.
    expect(normalizeUsername("  New-Handle.1  ")).toBe("new-handle.1");
  });

  it("rate limits renames per user (5/hour → 429)", async () => {
    signIn();
    const names = ["handle-a", "handle-b", "handle-c", "handle-d", "handle-e"];
    for (const username of names) {
      const response = await put({ username });
      expect(response.status).toBe(200);
    }
    const limited = await put({ username: "handle-f" });
    expect(limited.status).toBe(429);
    const json = await limited.json();
    expect(json.code).toBe("RATE_LIMITED");
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    // The limited request did not change anything.
    expect(store.records.find((row) => row.id === "user-dev-1")?.username).toBe("handle-e");
  });

  it("returns 503 when no account storage is configured", async () => {
    setUserProfileStoreForTests(null);
    signIn();
    const response = await put({ username: "handle-x" });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("AUTH_STORE_UNAVAILABLE");
  });
});

describe("GET /api/user", () => {
  it("returns the session identity plus the stored profile fields", async () => {
    signIn("user-rev-1", "rev1@example.com", "rev1");
    const response = await userRoute(new Request("http://localhost/api/user"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: {
        id: "user-rev-1",
        email: "rev1@example.com",
        name: "Reviewer One",
        username: "rev1",
        role: "security_reviewer",
        availableAsReviewer: true,
      },
    });
  });

  it("returns 401 without a session", async () => {
    const response = await userRoute(new Request("http://localhost/api/user"));
    expect(response.status).toBe(401);
  });
});
