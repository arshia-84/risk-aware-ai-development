import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RiskAwareDemo from "@/components/RiskAwareDemo";

// Phase 6: the demo reads the Auth.js session. The component tests run without a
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
  it("analyzes a prompt via real API, opens ApprovalDrawer for HIGH task, executes LOW task, and reports missing GITHUB_TOKEN gracefully", async () => {
    const user = userEvent.setup();

    const analyzePayload = {
      requestId: "req-ui-01",
      projectId: "demo-project",
      prompt: "Build an app with JWT authentication and a /health route.",
      source: "fallback",
      overallRiskScore: 78,
      overallTier: "HIGH",
      summary: "2 components decomposed: 1 HIGH, 1 LOW.",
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
          blastRadius: "Isolated read-only route.",
          blastRadiusScore: 10,
          recommendedMitigations: [],
          policyOverride: null,
        },
      ],
      auditHint: { persisted: true, mode: "local-file" },
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/vcs/status")) {
        return makeJsonResponse({
          githubConfigured: false,
          reason: "GITHUB_TOKEN is missing. Set GITHUB_TOKEN to create real pull requests.",
          defaultRepo: null,
          policies: { LOW: "ready", MEDIUM: "draft", HIGH: "gated" },
        });
      }
      if (url.includes("/api/projects/analyze/stream") || url.includes("/api/projects/analyze")) {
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
      if (url.includes("/api/tasks/comp-low-health/execute")) {
        return makeJsonResponse({
          ok: true,
          blocked: false,
          taskId: "comp-low-health",
          projectId: "demo-project",
          title: "Health Status Endpoint",
          riskLevel: "LOW",
          riskScore: 12,
          approvalStatus: "NOT_REQUIRED",
          action: "AUTO_BUILD",
          state: "COMPLETED",
          message: "Generated and verified.",
          events: [],
          generatedCode: {
            files: [
              {
                path: "src/app/api/health/route.ts",
                content: "export async function GET() { return Response.json({ ok: true }); }",
                kind: "implementation",
              },
            ],
            explanation: "Health endpoint",
          },
          diff: "--- /dev/null\n+++ b/src/app/api/health/route.ts\n+export async function GET() {}",
          verification: { status: "PASS", staticCheck: "PASS", sandbox: "SKIPPED", findings: [] },
        });
      }
      if (url.includes("/api/vcs/pull-request")) {
        return makeJsonResponse({
          ok: false,
          status: "missing_token",
          code: "GITHUB_TOKEN_MISSING",
          message: "GITHUB_TOKEN is missing or set to a placeholder value.",
          githubConfigured: false,
          pr: null,
          policy: { draft: false, blocked: false, readyToMerge: true, mode: "ready", labels: [] },
          warnings: ["Set GITHUB_TOKEN in your environment."],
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

    // Verify missing GITHUB_TOKEN banner is surfaced clearly on mount
    await waitFor(() => {
      expect(screen.getByTestId("vcs-token-banner")).toHaveTextContent(/GITHUB_TOKEN is missing/i);
    });

    // Trigger analysis via live API
    await user.click(screen.getByRole("button", { name: /Analyze Project/i }));

    await waitFor(() => {
      expect(screen.getAllByText("JWT Authentication Middleware").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("Health Status Endpoint").length).toBeGreaterThanOrEqual(1);
    });

    // Open Human Approval Gate Drawer for the HIGH risk task
    const reviewGateBtn = screen.getByRole("button", { name: /Open Human Approval Drawer/i });
    await user.click(reviewGateBtn);
    expect(screen.getByTestId("approval-drawer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Close approval drawer/i }));

    // Select LOW risk task and execute -> renders CodeDiff viewer
    await user.click(screen.getByRole("button", { name: /Health Status Endpoint.*LOW/i }));
    const executeLowBtn = screen.getByRole("button", { name: /Generate Code & Run Checks/i });
    await user.click(executeLowBtn);

    await waitFor(() => {
      expect(screen.getByTestId("code-diff-viewer")).toBeInTheDocument();
      expect(screen.getByTestId("code-diff-viewer")).toHaveTextContent("export async function GET()");
    });

    // Request GitHub PR -> surfaces explicit GITHUB_TOKEN_MISSING notice
    const prBtn = screen.getByRole("button", { name: /Request GitHub PR/i });
    await user.click(prBtn);

    await waitFor(() => {
      expect(screen.getByTestId("github-notice")).toHaveTextContent(/GITHUB_TOKEN is missing/i);
    });
  });
});
