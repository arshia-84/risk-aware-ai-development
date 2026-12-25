import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApprovalDrawer } from "@/components/governance/ApprovalDrawer";
import type { AuditReportClient, DashboardTask } from "@/types/ui";

const SAMPLE_HIGH_TASK: DashboardTask = {
  id: "task-jwt-auth",
  projectId: "proj-alpha",
  title: "Implement JWT Authentication & RBAC",
  domain: "auth",
  category: "auth",
  affectedLayers: ["auth", "middleware", "database"],
  riskDimensions: {
    authAuthzImpact: 95,
    dataSensitivity: 85,
    financialBillingExposure: 20,
    infraSchemaMutation: 60,
    externalApiBlastRadius: 75,
  },
  riskScore: 91,
  riskLevel: "HIGH",
  whyRisky: "Controls session tokens and role enforcement across all API routes.",
  whatCouldGoWrong: "Broken signature validation or missing RBAC checks allow full account takeover.",
  potentialConsequences: ["Unauthorized access to tenant records", "Privilege escalation"],
  recommendedAction: "Require security_reviewer sign-off and verified auth tests.",
  blastRadius: "Affects every authenticated endpoint and tenant boundary.",
  blastRadiusScore: 89,
  recommendedMitigations: [
    "Use httpOnly Secure SameSite cookies for refresh tokens",
    "Enforce server-side RBAC checks on every mutating route",
  ],
  policyOverride: "HIGH forced by deterministic policy: auth / JWT authentication",
  status: "BLOCKED_APPROVAL",
  approvalStatus: "BLOCKED_APPROVAL",
  selectedMitigations: [],
  policyAction: "HUMAN_APPROVAL",
  files: [],
  diff: null,
  verification: null,
  events: [],
  pr: null,
  githubNotice: null,
  lastAuditEntryId: null,
  lastAuditEntryHash: null,
  lastDecisionRationale: null,
};

const SAMPLE_AUDIT_REPORT: AuditReportClient = {
  ok: true,
  projectId: "proj-alpha",
  generatedAt: "2026-12-24T12:00:00.000Z",
  store: { kind: "file", durable: true, note: "Local JSONL audit file" },
  chain: {
    verified: true,
    checked: 2,
    headHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0",
    globalChain: { verified: true, checked: 2, headHash: "a1b2c3d4e5f60718" },
  },
  entries: [
    {
      id: "aud-001",
      projectId: "proj-alpha",
      taskId: "task-jwt-auth",
      decision: "APPROVED",
      actorEmail: "sec.lead@acme.dev",
      role: "security_reviewer",
      rationale: "Initial baseline review verified.",
      selectedMitigations: ["Use httpOnly Secure SameSite cookies for refresh tokens"],
      riskLevel: "HIGH",
      riskScore: 91,
      timestamp: "2026-12-24T11:55:00.000Z",
      prevHash: "0".repeat(64),
      entryHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0",
    },
  ],
};

function makeJsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ApprovalDrawer component", () => {
  it("renders nothing when closed and displays threat, blast radius, mitigations, and chain status when open", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ApprovalDrawer
        open={false}
        task={SAMPLE_HIGH_TASK}
        onClose={onClose}
        actorRole="security_reviewer"
        actorEmail="reviewer@example.com"
        auditReport={SAMPLE_AUDIT_REPORT}
      />,
    );

    expect(screen.queryByTestId("approval-drawer")).not.toBeInTheDocument();

    rerender(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={onClose}
        actorRole="security_reviewer"
        actorEmail="reviewer@example.com"
        auditReport={SAMPLE_AUDIT_REPORT}
      />,
    );

    expect(screen.getByRole("dialog", { name: /Human Approval Gate Drawer/i })).toBeInTheDocument();
    expect(screen.getByText("Implement JWT Authentication & RBAC")).toBeInTheDocument();
    expect(screen.getByText(SAMPLE_HIGH_TASK.whyRisky)).toBeInTheDocument();
    expect(screen.getByText(SAMPLE_HIGH_TASK.blastRadius)).toBeInTheDocument();
    expect(screen.getByText(/Chain Verified \(SHA-256\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Store: file \(durable\)/i)).toBeInTheDocument();
    expect(screen.getByText(/95\/100/)).toBeInTheDocument();
  });

  it("keeps Approve & Unlock disabled until at least one mitigation is checked, then calls POST /approve and refreshes audit chain", async () => {
    vi.stubEnv("NEXT_PUBLIC_ALLOW_DEV_IMPERSONATION", "true");
    const user = userEvent.setup();
    const onDecisionRecorded = vi.fn();
    const onAuditUpdated = vi.fn();

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/tasks/task-jwt-auth/approve")) {
        expect(init?.method).toBe("POST");
        const headers = new Headers(init?.headers);
        // Dev-only identity headers are sent only when ALLOW_DEV_IMPERSONATION's UI flag is on.
        expect(headers.get("x-actor-role")).toBe("security_reviewer");
        expect(headers.get("x-actor-email")).toBe("reviewer@example.com");
        const parsedBody = JSON.parse(String(init?.body)) as {
          rationale: string;
          selectedMitigations: string[];
        };
        expect(parsedBody.selectedMitigations).toContain(
          "Use httpOnly Secure SameSite cookies for refresh tokens",
        );
        expect(parsedBody.rationale).toMatch(/Verified cookie controls/i);

        return makeJsonResponse({
          ok: true,
          decision: "APPROVED",
          task: { id: "task-jwt-auth", status: "APPROVED" },
          entry: {
            id: "aud-002",
            entryHash: "f".repeat(64),
          },
          chain: { verified: true },
          sideEffects: { warnings: [] },
        });
      }
      if (url.includes("/api/projects/proj-alpha/audit")) {
        return makeJsonResponse(SAMPLE_AUDIT_REPORT);
      }
      return makeJsonResponse({ ok: false }, 404);
    });

    render(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={vi.fn()}
        actorRole="security_reviewer"
        actorEmail="reviewer@example.com"
        auditReport={null}
        onDecisionRecorded={onDecisionRecorded}
        onAuditUpdated={onAuditUpdated}
        fetcher={mockFetch as unknown as typeof fetch}
      />,
    );

    const approveBtn = screen.getByRole("button", { name: /Approve & Unlock/i });
    expect(approveBtn).toBeDisabled();

    // Check first required mitigation
    const checkbox = screen.getByLabelText("Use httpOnly Secure SameSite cookies for refresh tokens");
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(approveBtn).toBeEnabled();

    // Edit rationale
    const rationaleInput = screen.getByRole("textbox", { name: /Reviewer Rationale/i });
    await user.clear(rationaleInput);
    await user.type(rationaleInput, "Verified cookie controls and RBAC boundaries.");
    await user.click(approveBtn);

    await waitFor(() => {
      expect(screen.getByTestId("drawer-success-banner")).toHaveTextContent(/Decision recorded: APPROVED/i);
    });
    expect(onDecisionRecorded).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-jwt-auth",
        decision: "APPROVED",
        entryId: "aud-002",
        chainVerified: true,
      }),
    );
    expect(onAuditUpdated).toHaveBeenCalledWith(SAMPLE_AUDIT_REPORT, null);
  });

  it("supports rejecting a task and displays server RBAC errors cleanly when actor is developer", async () => {
    const user = userEvent.setup();
    const onRoleChange = vi.fn();

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/tasks/task-jwt-auth/reject")) {
        return makeJsonResponse(
          {
            ok: false,
            code: "FORBIDDEN",
            message: "Role 'developer' is not permitted to decide HIGH-risk tasks.",
          },
          403,
        );
      }
      return makeJsonResponse({ ok: false }, 404);
    });

    render(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={vi.fn()}
        actorRole="developer"
        actorEmail="developer@example.com"
        onActorRoleChange={onRoleChange}
        auditReport={null}
        fetcher={mockFetch as unknown as typeof fetch}
      />,
    );

    expect(screen.getByRole("note")).toHaveTextContent(/Insufficient role/i);

    const select = screen.getByLabelText("Acting Reviewer Identity");
    await user.selectOptions(select, "security_reviewer");
    expect(onRoleChange).toHaveBeenCalledWith("security_reviewer", "reviewer@example.com");

    const rejectBtn = screen.getByRole("button", { name: /Reject Task/i });
    await user.click(rejectBtn);

    await waitFor(() => {
      expect(screen.getByTestId("drawer-error-alert")).toHaveTextContent(/Insufficient role/i);
    });
  });

  it("refreshes audit status from GET /api/projects/[id]/audit and closes on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onAuditUpdated = vi.fn();

    const mockFetch = vi.fn(async () => makeJsonResponse(SAMPLE_AUDIT_REPORT));

    render(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={onClose}
        actorRole="admin"
        actorEmail="admin@example.com"
        auditReport={null}
        onAuditUpdated={onAuditUpdated}
        fetcher={mockFetch as unknown as typeof fetch}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Refresh audit chain status/i }));
    await waitFor(() => {
      expect(onAuditUpdated).toHaveBeenCalledWith(SAMPLE_AUDIT_REPORT, null);
    });

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ApprovalDrawer identity (Phase 6)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the signed-in session identity read-only and hides the dev selector", () => {
    render(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={vi.fn()}
        actorRole="security_reviewer"
        actorEmail="reviewer@example.com"
        identityLocked={true}
        showDevSelector={false}
        auditReport={null}
      />,
    );
    expect(screen.getByTestId("drawer-identity")).toHaveTextContent(/Signed in as reviewer@example.com/);
    expect(screen.queryByLabelText("Acting Reviewer Identity")).not.toBeInTheDocument();
  });

  it("shows an insufficient-role message (not a raw 403) when a developer session tries to approve", async () => {
    const user = userEvent.setup();
    const mockFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: "Forbidden", code: "FORBIDDEN", message: "Requires security_reviewer or admin." }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
    );
    render(
      <ApprovalDrawer
        open={true}
        task={SAMPLE_HIGH_TASK}
        onClose={vi.fn()}
        actorRole="developer"
        actorEmail="developer@example.com"
        identityLocked={true}
        showDevSelector={false}
        auditReport={null}
        fetcher={mockFetch as unknown as typeof fetch}
      />,
    );
    await user.click(screen.getAllByRole("checkbox")[0]);
    const rationale = screen.getByPlaceholderText(/Explain why this HIGH-risk/i);
    await user.clear(rationale);
    await user.type(rationale, "Developer attempting self-approval of a HIGH-risk component.");
    await user.click(screen.getByRole("button", { name: /Approve & Unlock/i }));
    await waitFor(() => expect(screen.getAllByText(/Insufficient role/i).length).toBeGreaterThan(0));
    expect(screen.queryByText(/HTTP 403/)).not.toBeInTheDocument();
  });
});

