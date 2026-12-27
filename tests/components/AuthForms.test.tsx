import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describeGateError, ApiClientError } from "@/lib/clientApi";
import { LoginForm } from "@/components/auth/LoginForm";
import { SignupForm } from "@/components/auth/SignupForm";

const signInMock = vi.fn();
const routerReplace = vi.fn();
const routerRefresh = vi.fn();

vi.mock("next-auth/react", () => ({
  signIn: (...args: unknown[]) => signInMock(...args),
  signOut: vi.fn(),
  useSession: () => ({ data: null, status: "unauthenticated" }),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, refresh: routerRefresh }),
  usePathname: () => "/signup",
}));

beforeEach(() => {
  signInMock.mockReset();
  routerReplace.mockReset();
  routerRefresh.mockReset();
});

describe("client validation on /signup", () => {
  it("rejects a malformed email and a password under 8 characters without calling the API", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const user = userEvent.setup();
    render(<SignupForm />);

    await user.type(screen.getByLabelText("Username"), "ada");
    await user.type(screen.getByLabelText("Email"), "not-an-email");
    await user.type(screen.getByLabelText("Password"), "short");
    await user.click(screen.getByRole("button", { name: /Create account/i }));

    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(screen.getByText(/at least 8/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("client validation on /login", () => {
  it("does not call signIn when the email is malformed", async () => {
    const user = userEvent.setup();
    render(<LoginForm callbackUrl="/dashboard" />);
    await user.type(screen.getByLabelText("Email"), "bad");
    await user.type(screen.getByLabelText("Password"), "whatever1");
    await user.click(screen.getByRole("button", { name: /Sign in/i }));
    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(signInMock).not.toHaveBeenCalled();
  });

  it("signs in with redirect disabled and then goes to the original route", async () => {
    signInMock.mockResolvedValue({ error: undefined, ok: true });
    const user = userEvent.setup();
    render(<LoginForm callbackUrl="/demo" />);
    await user.type(screen.getByLabelText("Email"), "admin@example.com");
    await user.type(screen.getByLabelText("Password"), "Admin-dev-2026!");
    await user.click(screen.getByRole("button", { name: /Sign in/i }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/demo"));
    expect(signInMock).toHaveBeenCalledWith("credentials", {
      email: "admin@example.com",
      password: "Admin-dev-2026!",
      redirect: false,
    });
  });

  it("shows a generic invalid-credentials message on failure (no account enumeration)", async () => {
    signInMock.mockResolvedValue({ error: "CredentialsSignin", ok: false });
    const user = userEvent.setup();
    render(<LoginForm callbackUrl="/dashboard" />);
    await user.type(screen.getByLabelText("Email"), "nobody@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: /Sign in/i }));
    expect(await screen.findByText(/Invalid email or password/i)).toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();
  });
});

describe("describeGateError (Phase 6 UI mapping)", () => {
  it("maps 403 to an insufficient-role message naming the role, never a raw status", () => {
    const message = describeGateError(new ApiClientError("Forbidden", 403, "FORBIDDEN"), "developer");
    expect(message).toMatch(/^Insufficient role:/);
    expect(message).toContain('"developer" role');
    expect(message).not.toMatch(/HTTP 403/);
  });

  it("maps 401 to a sign-in prompt", () => {
    expect(describeGateError(new ApiClientError("Unauthorized", 401, "UNAUTHENTICATED"))).toMatch(/not signed in/i);
  });

  it("keeps other API errors with their code and status", () => {
    expect(describeGateError(new ApiClientError("Mitigation required", 400, "VALIDATION"))).toBe(
      "VALIDATION (HTTP 400): Mitigation required",
    );
  });

  it("falls back to the Error message for non-API errors", () => {
    expect(describeGateError(new Error("network down"))).toBe("network down");
  });
});
