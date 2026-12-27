// Phase P3 settings page: account info + AI provider (BYOK) status. Keys are
// server environment variables; the page must never render a secret value —
// only provider/model/configured state from the real getAiStatus().
import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@lib/auth/nextauth", () => ({
  auth: vi.fn(async () => ({
    user: { email: "rev@example.com", username: "rev1", role: "security_reviewer" },
  })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/settings",
}));
// Phase P4: the page renders client components (UsernameForm) that refresh the
// session after a rename; the page itself only needs useSession to exist.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated", update: vi.fn(async () => null) }),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import SettingsPage from "@/app/dashboard/settings/page";

const KEY_ENV = ["AI_PROVIDER", "AI_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"] as const;

describe("Settings page (Phase P3)", () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of KEY_ENV) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEY_ENV) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("shows the account and configured-provider state without leaking the key", async () => {
    process.env.AI_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-secret-value";

    const element = await SettingsPage();
    render(element);

    expect(screen.getByText("rev@example.com")).toBeInTheDocument();
    // Phase P4: the handle appears both in the account summary and in the
    // editable Username section.
    expect(screen.getAllByText("@rev1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Security reviewer").length).toBeGreaterThan(0);
    expect(screen.getByText("anthropic")).toBeInTheDocument();
    expect(screen.getByText(/Configured on the server/)).toBeInTheDocument();
    // Env-var names are shown for the operator; the secret value is not.
    expect(screen.getByText(/ANTHROPIC_API_KEY/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("sk-ant-test-secret-value");
  });

  it("reports not-configured when no provider key exists", async () => {
    const element = await SettingsPage();
    render(element);
    expect(screen.getByText(/Not configured/i)).toBeInTheDocument();
  });
});
