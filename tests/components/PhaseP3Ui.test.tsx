// Phase P3 UI additions: accessible chart fallbacks and the top nav with
// the inbox pending-count badge. Charts print every value as text (legend /
// numeric labels) alongside role="img"/progressbar semantics.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { RiskDistributionChart } from "@/components/charts/RiskDistributionChart";
import { RiskDimensionBars } from "@/components/charts/RiskDimensionBars";
import { RiskGauge, tierForScore } from "@/components/charts/RiskGauge";
import { AccountHeader } from "@/components/auth/AccountHeader";

const SESSION_USER = { email: "dev@example.com", username: "dev1", role: "developer" };

vi.mock("next-auth/react", () => ({
  signIn: vi.fn(),
  signOut: vi.fn(),
  useSession: () => ({ data: { user: SESSION_USER }, status: "authenticated" }),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

function mockFetchBadge(count: number) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ badgeCount: count, pendingCount: count }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("RiskDistributionChart (text fallback)", () => {
  it("renders an img-role summary and a legend with every tier count", () => {
    render(<RiskDistributionChart counts={{ LOW: 2, MEDIUM: 1, HIGH: 3 }} title="Risk distribution for Project X" />);

    const chart = screen.getByRole("img", { name: /Risk distribution for Project X/i });
    expect(chart).toHaveAttribute("aria-label", "Risk distribution for Project X: LOW: 2, MEDIUM: 1, HIGH: 3");
    expect(screen.getByText("LOW")).toBeInTheDocument();
    expect(screen.getByText("MEDIUM")).toBeInTheDocument();
    expect(screen.getByText("HIGH")).toBeInTheDocument();
    expect(screen.getByText("3 tasks")).toBeInTheDocument();
    expect(screen.getByText("1 task")).toBeInTheDocument();
  });

  it("shows explicit zero counts when there are no tasks", () => {
    render(<RiskDistributionChart counts={{ LOW: 0, MEDIUM: 0, HIGH: 0 }} title="Risk distribution" />);
    expect(screen.getByRole("img")).toHaveAttribute("aria-label", "Risk distribution: LOW: 0, MEDIUM: 0, HIGH: 0");
    expect(screen.getAllByText("0 tasks")).toHaveLength(3);
  });
});

describe("RiskDimensionBars (text fallback)", () => {
  it("shows every dimension label and numeric score with progressbar roles", () => {
    render(
      <RiskDimensionBars
        title="Risk breakdown for Authentication"
        dimensions={{
          dataSensitivity: 45,
          authAuthzImpact: 85,
          financialBillingExposure: 10,
          infraSchemaMutation: 65,
          externalApiBlastRadius: 30,
        }}
      />,
    );

    for (const name of ["Data sensitivity", "Auth/AuthZ impact", "Financial/Billing", "Infra/Schema", "External API"]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    // Numeric values print next to each bar ("85/100" is split across nodes).
    expect(screen.getByText((_, el) => el !== null && el.textContent === "85/100")).toBeInTheDocument();

    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(5);
    expect(bars[1]).toHaveAttribute("aria-label", "Auth/AuthZ impact: 85 out of 100");
    expect(bars[1]).toHaveAttribute("aria-valuenow", "85");
  });
});

describe("RiskGauge", () => {
  it("classifies tiers and prints score + tier as text", () => {
    expect(tierForScore(0)).toBe("LOW");
    expect(tierForScore(39)).toBe("LOW");
    expect(tierForScore(40)).toBe("MEDIUM");
    expect(tierForScore(69)).toBe("MEDIUM");
    expect(tierForScore(70)).toBe("HIGH");

    render(<RiskGauge score={82} />);
    expect(screen.getByRole("img", { name: /82 out of 100 \(HIGH risk\)/ })).toBeInTheDocument();
    expect(screen.getAllByText(/HIGH risk/).length).toBeGreaterThan(0);
    expect(screen.getByText((_, el) => el !== null && el.textContent === "82/100")).toBeInTheDocument();
  });
});

describe("AccountHeader nav (Phase P3)", () => {
  it("shows Dashboard/New Analysis/Inbox/Settings links and the pending badge", async () => {
    const fetcher = mockFetchBadge(4);
    vi.stubGlobal("fetch", fetcher);
    try {
      render(<AccountHeader />);

      expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/dashboard");
      expect(screen.getByRole("link", { name: "New Analysis" })).toHaveAttribute("href", "/dashboard/new");
      expect(screen.getByRole("link", { name: /Inbox/i })).toHaveAttribute("href", "/dashboard/inbox");
      expect(screen.getAllByRole("link", { name: "Settings" }).length).toBeGreaterThan(0);

      await waitFor(() => expect(screen.getByTestId("inbox-badge")).toHaveTextContent("4"));
      expect(screen.getByRole("link", { name: /Inbox, 4 unread/i })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits the badge at zero pending", async () => {
    const fetcher = mockFetchBadge(0);
    vi.stubGlobal("fetch", fetcher);
    try {
      render(<AccountHeader />);
      await waitFor(() =>
        expect(fetcher).toHaveBeenCalledWith("/api/reviewer-requests?status=pending", { cache: "no-store" }),
      );
      expect(screen.queryByTestId("inbox-badge")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Inbox" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
