// Phase P2 — reviewer-request UI flows (client components).
//
//   * /dashboard/new (stepped): picking "Request another reviewer" requires a
//     username (nothing is analyzed while it is empty); with one, the request
//     is sent to the freshly analyzed project before navigating there.
//   * Project detail section: status line reflects the latest request and
//     the requester can cancel a PENDING ask.
//   * Inbox actions: Accept calls the accept endpoint.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";
import { ReviewerRequestSection } from "@/components/dashboard/ReviewerRequestSection";
import { InboxRequestActions } from "@/components/dashboard/InboxRequestActions";
import type { ReviewRequestClient } from "@/lib/clientApi";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/new",
}));

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

const ANALYZE_PAYLOAD = {
  requestId: "req-p2-01",
  projectId: "proj-p2-new",
  prompt: "Build an app with JWT authentication.",
  persisted: "database",
  source: "mock",
  overallRiskScore: 40,
  riskTier: "MEDIUM",
  highRiskCount: 0,
  stages: [],
  components: [],
};

interface RecordedCall {
  url: string;
  body: string | null;
}

function recordingFetcher(reviewRequestStatus = "PENDING") {
  const calls: RecordedCall[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === "string" ? init.body : null });
    if (url.includes("/api/projects/analyze")) return jsonResponse(ANALYZE_PAYLOAD);
    if (url.includes("/reviewer-request")) {
      return jsonResponse(
        {
          ok: true,
          request: {
            id: "rr-1",
            projectId: "proj-p2-new",
            projectName: "Payments App",
            requesterId: "user-dev-1",
            requesterUsername: "dev1",
            reviewerId: null,
            reviewerUsername: "rev1",
            message: null,
            status: reviewRequestStatus,
            createdAt: "2026-12-27T12:00:00.000Z",
            respondedAt: null,
          },
        },
        201,
      );
    }
    return jsonResponse({ ok: false }, 404);
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls };
}

describe("NewAnalysisForm security-reviewer choice (Phase P2)", () => {
  it("requires a username when 'Request another reviewer' is picked — nothing is analyzed while empty", async () => {
    const user = userEvent.setup();
    const { fetcher, calls } = recordingFetcher();
    const onAnalyzed = vi.fn();

    render(<NewAnalysisForm fetcher={fetcher} onAnalyzed={onAnalyzed} canSelfReview={false} currentUsername="dev1" />);

    await user.type(screen.getByLabelText(/Requirement prompt/i), "Build a billing portal with webhooks.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("radio", { name: /Request another reviewer/i }));
    await user.click(screen.getByRole("button", { name: /Continue/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/security reviewer's username/i);
    expect(calls).toHaveLength(0);
    expect(onAnalyzed).not.toHaveBeenCalled();
  });

  it("sends the reviewer request for the new project after analysis", async () => {
    const user = userEvent.setup();
    const { fetcher, calls } = recordingFetcher();
    const onAnalyzed = vi.fn();

    render(<NewAnalysisForm fetcher={fetcher} onAnalyzed={onAnalyzed} canSelfReview={false} currentUsername="dev1" />);

    await user.type(screen.getByLabelText(/Requirement prompt/i), "Build a billing portal with webhooks.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("radio", { name: /Request another reviewer/i }));
    await user.type(screen.getByLabelText(/Security reviewer username/i), "rev1");
    await user.type(screen.getByLabelText(/Message/i), "Please check the billing webhook.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await user.click(screen.getByRole("button", { name: /Analyze & save project/i }));

    await waitFor(() => expect(onAnalyzed).toHaveBeenCalledWith("proj-p2-new"));

    const ask = calls.find((c) => c.url.includes("/api/projects/proj-p2-new/reviewer-request"));
    expect(ask).toBeDefined();
    const body = JSON.parse(ask?.body ?? "{}") as { reviewerUsername?: string; message?: string };
    expect(body.reviewerUsername).toBe("rev1");
    expect(body.message).toContain("billing webhook");
  });

  it("enables the self option for developers (the owner's decision)", async () => {
    const user = userEvent.setup();
    render(<NewAnalysisForm canSelfReview currentUsername="dev1" onAnalyzed={() => undefined} />);
    await user.type(screen.getByLabelText(/Requirement prompt/i), "Build a billing portal with webhooks.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    const selfRadio = screen.getByRole("radio", { name: /I will handle approvals myself/i });
    expect(selfRadio).not.toBeDisabled();
    expect(screen.getByText(/You \(@dev1\) become the designated approver/i)).toBeInTheDocument();
  });

  it("disables the self option when canSelfReview is false, with the reason", async () => {
    const user = userEvent.setup();
    render(<NewAnalysisForm canSelfReview={false} currentUsername="dev1" onAnalyzed={() => undefined} />);
    await user.type(screen.getByLabelText(/Requirement prompt/i), "Build a billing portal with webhooks.");
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    const selfRadio = screen.getByRole("radio", { name: /I will handle approvals myself/i });
    expect(selfRadio).toBeDisabled();
    expect(screen.getByText(/Self-approval is unavailable for this project/i)).toBeInTheDocument();
  });
});

const baseRequest: ReviewRequestClient = {
  id: "rr-9",
  projectId: "proj-1",
  projectName: "Payments App",
  requesterId: "user-dev-1",
  requesterUsername: "dev1",
  reviewerId: null,
  reviewerUsername: "rev1",
  message: "Please review.",
  status: "PENDING",
  createdAt: "2026-12-27T12:00:00.000Z",
  respondedAt: null,
};

describe("ReviewerRequestSection (Phase P2)", () => {
  it("shows the waiting status and lets the requester cancel a pending request", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/api/reviewer-requests/rr-9/cancel");
      return jsonResponse({ ok: true, request: { ...baseRequest, status: "CANCELLED" } });
    }) as unknown as typeof fetch;

    render(
      <ReviewerRequestSection
        projectId="proj-1"
        latestRequest={baseRequest}
        canSelfReview={false}
        currentUsername="dev1"
        isRequester
        fetcher={fetcher}
        onChanged={onChanged}
      />,
    );

    expect(screen.getByTestId("reviewer-status")).toHaveTextContent(/Waiting for @rev1/);
    await user.click(screen.getByRole("button", { name: /Cancel request/i }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("shows the accepted-by status without a form", () => {
    render(
      <ReviewerRequestSection
        projectId="proj-1"
        latestRequest={{ ...baseRequest, status: "ACCEPTED", reviewerId: "user-rev-1", respondedAt: "2026-12-27T13:00:00.000Z" }}
        canSelfReview={false}
        currentUsername="dev1"
        isRequester
      />,
    );
    expect(screen.getByTestId("reviewer-status")).toHaveTextContent(/Accepted by @rev1/);
    expect(screen.queryByRole("button", { name: /Send reviewer request/i })).not.toBeInTheDocument();
  });
});

describe("InboxRequestActions (Phase P2)", () => {
  it("Accept calls the accept endpoint and reports the outcome", async () => {
    const user = userEvent.setup();
    const onResponded = vi.fn();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/api/reviewer-requests/rr-9/accept");
      return jsonResponse({ ok: true, request: { ...baseRequest, status: "ACCEPTED", reviewerId: "user-rev-1" } });
    }) as unknown as typeof fetch;

    render(<InboxRequestActions requestId="rr-9" reviewerUsername="rev1" fetcher={fetcher} onResponded={onResponded} />);

    await user.click(screen.getByRole("button", { name: /Accept review request/i }));
    await waitFor(() => expect(onResponded).toHaveBeenCalledWith("ACCEPTED"));
  });
});
