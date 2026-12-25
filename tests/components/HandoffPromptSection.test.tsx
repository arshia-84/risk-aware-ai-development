import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HandoffPromptSection } from "@/components/handoff/HandoffPromptSection";

const PROMPT = "# Handoff prompt: Docs page\n\n---\n\nPaste this prompt into your coding agent (Claude Code, Cursor, Copilot, Aider).\n";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  Object.defineProperty(URL, "createObjectURL", { value: vi.fn(() => "blob:handoff"), configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HandoffPromptSection", () => {
  it("HIGH and not yet approved: shows 'Approve first', disables both buttons, and never calls the API", () => {
    const fetcher = vi.fn();
    render(
      <HandoffPromptSection taskId="authentication" riskLevel="HIGH" approvedByHuman={false} fetcher={fetcher as unknown as typeof fetch} />,
    );
    expect(screen.getByText(/Approve first/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy Prompt/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Download \.md/i })).toBeDisabled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByTestId("handoff-prompt-section")).toHaveAttribute("data-status", "locked");
  });

  it("LOW: fetches the prompt, copies it to the clipboard, and downloads a .md file", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ prompt: PROMPT, format: "markdown", tier: "LOW", ready: true }));
    const createObjectURL = vi.mocked(URL.createObjectURL);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(<HandoffPromptSection taskId="docs-page" riskLevel="LOW" approvedByHuman={false} fetcher={fetcher as unknown as typeof fetch} />);

    const copy = screen.getByRole("button", { name: /Copy Prompt/i });
    await waitFor(() => expect(copy).toBeEnabled());
    expect(fetcher).toHaveBeenCalledWith("/api/tasks/docs-page/handoff", expect.objectContaining({ method: "GET" }));

    await user.click(copy);
    // userEvent.setup() installs its own clipboard; read back what was copied.
    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(await screen.findByRole("button", { name: /Copied/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Download \.md/i }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalled();
  });

  it("MEDIUM: shows the peer-review note and an enabled prompt", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ prompt: PROMPT, format: "markdown", tier: "MEDIUM", ready: true }));
    render(<HandoffPromptSection taskId="profile-crud" riskLevel="MEDIUM" approvedByHuman={false} fetcher={fetcher as unknown as typeof fetch} />);
    expect(screen.getByText(/Peer review is required before merge/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /Copy Prompt/i })).toBeEnabled());
  });

  it("HIGH approved: fetches the prompt and unlocks the buttons", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ prompt: PROMPT, format: "markdown", tier: "HIGH", ready: true }));
    render(<HandoffPromptSection taskId="authentication" riskLevel="HIGH" approvedByHuman={true} fetcher={fetcher as unknown as typeof fetch} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Copy Prompt/i })).toBeEnabled());
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("shows the lock if the server answers 409 (approval not recorded in the ledger)", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ error: "Approve first.", code: "APPROVAL_REQUIRED", tier: "HIGH", ready: false }, 409),
    );
    render(<HandoffPromptSection taskId="authentication" riskLevel="HIGH" approvedByHuman={true} fetcher={fetcher as unknown as typeof fetch} />);
    expect(await screen.findByText(/Approve first/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy Prompt/i })).toBeDisabled();
  });
});
