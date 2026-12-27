// Phase P3 — refresh simulation: nothing analyzes itself.
//
// The old demo workspace (which analyzed on mount/preset click) is deleted.
// The only analysis surface is the stepped `/dashboard/new` form, and it
// calls the analyze endpoint exactly once — when the final
// "Analyze & save project" button on step 3 is pressed. Rendering the form
// or moving between steps performs zero analyze requests.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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
  components: [],
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

/** Records every URL the component calls; only analyze (+ reviewer ask) are expected. */
function recordingFetcher() {
  const calls: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api/projects/analyze")) return jsonResponse(ANALYZE_PAYLOAD);
    if (url.includes("/reviewer-request")) return jsonResponse({ ok: true, request: { id: "rr-1", status: "PENDING" } }, 201);
    return jsonResponse({ ok: false }, 404);
  });
  const analyzeCalls = () => calls.filter((url) => url.includes("/api/projects/analyze"));
  return { fetcher: fetcher as unknown as typeof fetch, calls, analyzeCalls };
}

describe("refresh simulation — no analysis without explicit final click", () => {
  it("mounting and stepping through the form calls nothing until Analyze is pressed, then exactly once", async () => {
    const user = userEvent.setup();
    const recorder = recordingFetcher();
    const onAnalyzed = vi.fn();

    render(<NewAnalysisForm fetcher={recorder.fetcher} onAnalyzed={onAnalyzed} />);

    // Mount (= refresh/revisit) must not analyze anything.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    // Step 1 → 2 → 3 still analyzes nothing.
    await user.type(
      screen.getByLabelText(/Requirement prompt/i),
      "Build an app with JWT authentication and a /health route.",
    );
    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /Continue/i }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recorder.analyzeCalls()).toHaveLength(0);

    // The explicit final click is the single trigger.
    await user.click(screen.getByRole("button", { name: /Analyze & save project/i }));
    await waitFor(() => expect(recorder.analyzeCalls()).toHaveLength(1));
    await waitFor(() => expect(onAnalyzed).toHaveBeenCalledWith("proj-refresh"));
  });

  it("step 1 blocks progression with a too-short prompt and performs no request", async () => {
    const user = userEvent.setup();
    const recorder = recordingFetcher();

    render(<NewAnalysisForm fetcher={recorder.fetcher} onAnalyzed={() => undefined} />);
    await user.click(screen.getByRole("button", { name: /Continue/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 8 characters/i);
    expect(recorder.analyzeCalls()).toHaveLength(0);
    expect(recorder.calls).toHaveLength(0);
  });
});
