// Phase P1 — refresh simulation: nothing analyzes itself.
//
// Regression guard for "analysis sometimes starts without explicit user
// action". The workspace used to call POST /api/projects/analyze from a
// mount effect (and on preset clicks). Now:
//   * rendering/refreshing the page performs zero analyze requests;
//   * selecting a preset only fills the prompt;
//   * Reset only clears the UI;
//   * exactly one analyze request is issued per explicit "Analyze Project" click.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RiskAwareDemo from "@/components/RiskAwareDemo";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated", update: vi.fn() }),
  signIn: vi.fn(),
  signOut: vi.fn(),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/new",
}));

const ANALYZE_PAYLOAD = {
  requestId: "req-refresh-01",
  projectId: "proj-refresh",
  prompt: "Build an app with JWT authentication and a /health route.",
  persisted: "database",
  source: "mock",
  overallRiskScore: 40,
  riskTier: "MEDIUM",
  highRiskCount: 0,
  stages: [],
  components: [
    {
      id: "comp-low-health",
      title: "Health Status Endpoint",
      domain: "api",
      category: "API",
      affectedLayers: ["api"],
      riskDimensions: {
        authAuthzImpact: 5,
        dataSensitivity: 5,
        financialBillingExposure: 0,
        infraSchemaMutation: 5,
        externalApiBlastRadius: 5,
      },
      riskScore: 12,
      riskLevel: "LOW",
      whyRisky: "Read-only health probe.",
      whatCouldGoWrong: "Minimal impact.",
      potentialConsequences: [],
      recommendedAction: "Proceed autonomously.",
      description: "Read-only liveness probe.",
      acceptanceCriteria: ["GET /health returns 200."],
      blastRadius: "Isolated read-only route.",
      blastRadiusScore: 10,
      recommendedMitigations: [],
      policyOverride: null,
      status: "PENDING",
    },
  ],
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

/** Records every URL the component calls; only analyze + audit are expected. */
function recordingFetcher() {
  const calls: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api/projects/analyze")) return jsonResponse(ANALYZE_PAYLOAD);
    if (url.includes("/audit")) {
      return jsonResponse({
        ok: true,
        projectId: "proj-refresh",
        generatedAt: "2026-12-27T12:00:00.000Z",
        store: { kind: "database", durable: true },
        chain: { verified: true, checked: 0, headHash: null, globalChain: { verified: true, checked: 0, headHash: null } },
        entries: [],
      });
    }
    if (url.includes("/handoff")) {
      return jsonResponse({ prompt: "# Handoff prompt: Health Status Endpoint", format: "markdown", tier: "LOW", ready: true });
    }
    return jsonResponse({ ok: false }, 404);
  });
  const analyzeCalls = () => calls.filter((url) => url.includes("/api/projects/analyze"));
  return { fetcher: fetcher as unknown as typeof fetch, calls, analyzeCalls };
}

describe("refresh simulation — no analysis without an explicit click", () => {
  it("the workspace renders without calling the analyze endpoint, and analyzes once per click", async () => {
    const user = userEvent.setup();
    const recorder = recordingFetcher();

    render(<RiskAwareDemo initialPrompt={ANALYZE_PAYLOAD.prompt} fetcher={recorder.fetcher} />);

    // Mount (= refresh/revisit) must not analyze anything.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    // Selecting a preset only fills the textarea.
    await user.click(screen.getByRole("button", { name: /Low-Risk UI & CRUD Only/i }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    // Reset only clears the UI.
    await user.click(screen.getByRole("button", { name: /^Reset$/i }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    // The explicit click is the single trigger.
    await user.click(screen.getByRole("button", { name: /Analyze Project/i }));
    await waitFor(() => expect(recorder.analyzeCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getAllByText("Health Status Endpoint").length).toBeGreaterThanOrEqual(1),
    );
  });

  it("the /dashboard/new form calls nothing until the submit button is pressed", async () => {
    const user = userEvent.setup();
    const recorder = recordingFetcher();

    render(<NewAnalysisForm fetcher={recorder.fetcher} onAnalyzed={() => undefined} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /Analyze & save project/i }));
    await waitFor(() => expect(recorder.analyzeCalls()).toHaveLength(1));
  });
});
