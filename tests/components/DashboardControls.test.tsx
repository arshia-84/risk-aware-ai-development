// Phase 7 dashboard components: approval controls + new-analysis form.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";
import { ProjectApprovalControls } from "@/components/dashboard/ProjectApprovalControls";

const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  mockPush.mockClear();
  mockRefresh.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ProjectApprovalControls", () => {
  it("developer (non-reviewer) sees the locked explanation and cannot act", () => {
    render(
      <ProjectApprovalControls
        taskId="task-high"
        riskLevel="HIGH"
        recommendedMitigations={["Control A"]}
        canDecide={false}
        actorEmail="dev@example.com"
        actorRole="developer"
      />,
    );
    expect(screen.getByText(/security reviewer or admin/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve task/i })).not.toBeInTheDocument();
  });

  it("reviewer must acknowledge a mitigation + rationale, then approves via the API", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toContain("/api/tasks/task-high/approve");
      const body = JSON.parse(String(init?.body)) as { selectedMitigations: string[]; rationale: string };
      expect(body.selectedMitigations).toEqual(["Control A"]);
      expect(body.rationale.length).toBeGreaterThanOrEqual(5);
      return jsonResponse({
        ok: true,
        decision: "APPROVED",
        entry: { id: "entry-1", entryHash: "abc123" },
        chain: { verified: true },
      });
    });

    render(
      <ProjectApprovalControls
        taskId="task-high"
        riskLevel="HIGH"
        recommendedMitigations={["Control A", "Control B"]}
        canDecide
        actorEmail="reviewer@example.com"
        actorRole="security_reviewer"
        fetcher={fetcher as unknown as typeof fetch}
      />,
    );

    const approve = screen.getByRole("button", { name: /Approve task/i });
    await user.click(approve);
    expect(await screen.findByText(/Acknowledge at least one/i)).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText("Control A"));
    await user.click(approve);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Approved\. Audit entry entry-1/i)).toBeInTheDocument();
    expect(mockRefresh).toHaveBeenCalled();
  });
});

describe("NewAnalysisForm", () => {
  it("submits to the analyze endpoint and hands the new project id to onAnalyzed", async () => {
    const user = userEvent.setup();
    const onAnalyzed = vi.fn();
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toContain("/api/projects/analyze");
      const body = JSON.parse(String(init?.body)) as { prompt: string; projectName?: string };
      expect(body.prompt).toContain("project management");
      return jsonResponse({
        requestId: "req-1",
        prompt: body.prompt,
        projectId: "proj-new-1",
        persisted: "local-registry",
        source: "mock",
        components: [
          {
            id: "docs-page",
            title: "Docs page",
            domain: "ui",
            affectedLayers: ["frontend"],
            riskDimensions: {
              dataSensitivity: 5,
              authAuthzImpact: 10,
              financialBillingExposure: 0,
              infraSchemaMutation: 15,
              externalApiBlastRadius: 25,
            },
            whyRisky: "Low risk.",
            whatCouldGoWrong: "Minor.",
            recommendedAction: "Build it.",
            riskScore: 18,
            riskLevel: "LOW",
            status: "PENDING",
            policyOverride: null,
          },
        ],
        overallRiskScore: 18,
        riskTier: "LOW",
        highRiskCount: 0,
        stages: [],
      });
    });

    render(<NewAnalysisForm fetcher={fetcher as unknown as typeof fetch} onAnalyzed={onAnalyzed} />);
    await user.type(screen.getByLabelText(/Project name/i), "My Project");
    await user.type(
      screen.getByLabelText(/Requirement prompt/i),
      "Build a project management application with authentication and payments.",
    );
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("button", { name: /Analyze & save project/i }));

    await waitFor(() => expect(onAnalyzed).toHaveBeenCalledWith("proj-new-1"));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("redirects to the project detail page by default", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () =>
      jsonResponse({
        requestId: "req-2",
        prompt: "x",
        projectId: "proj-redirect",
        persisted: "database",
        source: "mock",
        components: [],
        overallRiskScore: 0,
        riskTier: "LOW",
        highRiskCount: 0,
        stages: [],
      }),
    );

    render(<NewAnalysisForm fetcher={fetcher as unknown as typeof fetch} />);
    await user.type(screen.getByLabelText(/Requirement prompt/i), "Build a small project management tool.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("button", { name: /Analyze & save project/i }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard/projects/proj-redirect"));
  });
});
