import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RiskAwareDemo from "@/components/RiskAwareDemo";

// The demo reads the Auth.js session. The component tests run without a
// session (dev identity path), so the hook is replaced with an anonymous session.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated", update: vi.fn() }),
  signIn: vi.fn(),
  signOut: vi.fn(),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));

function makeJsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("RiskAwareDemo wired frontend workspace", () => {
  it("analyzes a prompt via real API, opens ApprovalDrawer for the HIGH task, and shows the LOW task's handoff prompt (no code execution, no PR creation)", async () => {
    const user = userEvent.setup();

    const analyzePayload = {
      requestId: "req-ui-01",
      projectId: "demo-project",
      prompt: "Build an app with JWT authentication and a /health route.",
      source: "mock",
      overallRiskScore: 78,
      riskTier: "HIGH",
      components: [
        {
          id: "comp-high-auth",
          title: "JWT Authentication Middleware",
          domain: "auth",
          category: "auth",
          affectedLayers: ["auth", "api"],
          riskDimensions: {
            authAuthzImpact: 95,
            dataSensitivity: 80,
            financialBillingExposure: 10,
            infraSchemaMutation: 45,
            externalApiBlastRadius: 70,
          },
          riskScore: 88,
          riskLevel: "HIGH",
          whyRisky: "Manages session tokens and role checks.",
          whatCouldGoWrong: "Token forgery or privilege escalation.",
          potentialConsequences: ["Account takeover"],
          recommendedAction: "Require Human Approval Gate.",
          description: "Session token issuance and verification middleware.",
          acceptanceCriteria: ["Forged tokens are rejected in tests."],
          blastRadius: "All authenticated routes.",
          blastRadiusScore: 85,
          recommendedMitigations: ["Rotate signing keys and use httpOnly cookies"],
          policyOverride: "HIGH forced by auth policy",
        },
        {
          id: "comp-low-health",
          title: "Health Status Endpoint",
          domain: "api",
          category: "api",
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
        },
      ],
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/projects/analyze")) {
        return makeJsonResponse(analyzePayload);
      }
      if (url.includes("/api/projects/demo-project/audit")) {
        return makeJsonResponse({
          ok: true,
          projectId: "demo-project",
          generatedAt: "2026-12-24T12:00:00.000Z",
          store: { kind: "file", durable: true },
          chain: {
            verified: true,
            checked: 0,
            headHash: null,
            globalChain: { verified: true, checked: 0, headHash: null },
          },
          entries: [],
        });
      }
      if (url.includes("/api/tasks/comp-low-health/handoff")) {
        return makeJsonResponse({
          prompt:
            "# Handoff prompt: Health Status Endpoint\n\n**Risk tier:** LOW\n\n## Goal\n\n> Add a health endpoint.\n\nPaste this prompt into your coding agent (Claude Code, Cursor, Copilot, Aider).",
          format: "markdown",
          tier: "LOW",
          ready: true,
        });
      }
      return makeJsonResponse({ ok: false }, 404);
    });

    render(
      <RiskAwareDemo
        autoLoad={false}
        initialPrompt="Build an app with JWT authentication and a /health route."
        fetcher={mockFetch as unknown as typeof fetch}
      />,
    );

    // Trigger analysis via live API.
    await user.click(screen.getByRole("button", { name: /Analyze Project/i }));

    await waitFor(() => {
      expect(screen.getAllByText("JWT Authentication Middleware").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("Health Status Endpoint").length).toBeGreaterThanOrEqual(1);
    });

    // No code-generation or PR surface exists in the governance-only workspace.
    expect(screen.queryByRole("button", { name: /Generate Code/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /GitHub PR/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("legacy-code-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("vcs-token-banner")).not.toBeInTheDocument();

    // Open Human Approval Gate Drawer for the HIGH risk task (initial selection).
    const reviewGateBtn = screen.getByRole("button", { name: /Open Human Approval Drawer/i });
    await user.click(reviewGateBtn);
    expect(screen.getByTestId("approval-drawer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Close approval drawer/i }));

    // Select the LOW risk task: its governance-signed handoff prompt loads.
    await user.click(screen.getByRole("button", { name: /Health Status Endpoint.*LOW/i }));

    await waitFor(() => {
      expect(screen.getByText(/Handoff prompt: Health Status Endpoint/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Paste this prompt into your coding agent/)).toBeInTheDocument();
    // LLM-authored description / acceptance criteria from decomposition are shown.
    expect(screen.getAllByText(/Read-only liveness probe/).length).toBeGreaterThanOrEqual(1);
  });
});
