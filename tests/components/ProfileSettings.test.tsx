// Phase P4 — Settings username form + inbox reviewer opt-in checkbox.
//
//   * UsernameForm: shows the current handle, saves a new one (PUT
//     /api/user/username), refreshes the session, and surfaces the 409
//     "already taken" error instead of a generic failure.
//   * InboxRequestActions: the opt-in checkbox is required for developers —
//     Accept stays disabled until it is ticked, and the tick is sent as
//     `availableAsReviewer: true`. Security reviewers do not need it.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UsernameForm } from "@/components/dashboard/UsernameForm";
import { ReviewerAvailabilityToggle } from "@/components/dashboard/ReviewerAvailabilityToggle";
import { InboxRequestActions } from "@/components/dashboard/InboxRequestActions";

const updateSession = vi.fn(async () => null);
const refresh = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated", update: updateSession }),
  signIn: vi.fn(),
  signOut: vi.fn(),
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }),
  usePathname: () => "/dashboard/settings",
}));

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("UsernameForm (Phase P4)", () => {
  it("shows the current username, saves a new one and refreshes the session", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ ok: true, username: "new-handle" }));
    render(<UsernameForm currentUsername="dev1" fetcher={fetcher as unknown as typeof fetch} />);

    expect(screen.getByTestId("current-username")).toHaveTextContent("@dev1");

    const input = screen.getByLabelText("New username");
    await user.clear(input);
    await user.type(input, "New-Handle");
    await user.click(screen.getByRole("button", { name: /Save username/i }));

    await waitFor(() => expect(screen.getByTestId("current-username")).toHaveTextContent("@new-handle"));
    expect(fetcher).toHaveBeenCalledWith("/api/user/username", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "New-Handle" }),
    });
    expect(screen.getByRole("status")).toHaveTextContent("Username updated to @new-handle");
    expect(updateSession).toHaveBeenCalledWith({ username: "new-handle" });
    expect(refresh).toHaveBeenCalled();
  });

  it("shows a clear error when the username is already taken (409)", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () =>
      jsonResponse({ error: "This username is already taken.", code: "USERNAME_TAKEN" }, 409),
    );
    render(<UsernameForm currentUsername="dev1" fetcher={fetcher as unknown as typeof fetch} />);

    const input = screen.getByLabelText("New username");
    await user.clear(input);
    await user.type(input, "rev1");
    await user.click(screen.getByRole("button", { name: /Save username/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("@rev1 is already taken"));
    expect(screen.getByTestId("current-username")).toHaveTextContent("@dev1");
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("validates the format before calling the API", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ ok: true, username: "whatever" }));
    render(<UsernameForm currentUsername="dev1" fetcher={fetcher as unknown as typeof fetch} />);

    const input = screen.getByLabelText("New username");
    await user.clear(input);
    await user.type(input, "no spaces");
    await user.click(screen.getByRole("button", { name: /Save username/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/letters, digits/i));
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("ReviewerAvailabilityToggle (Phase P4)", () => {
  it("saves the opt-in and reports success", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ ok: true, availableAsReviewer: true }));
    render(<ReviewerAvailabilityToggle initialAvailable={false} fetcher={fetcher as unknown as typeof fetch} />);

    const checkbox = screen.getByTestId("reviewer-availability-checkbox");
    expect(checkbox).not.toBeChecked();

    await user.click(checkbox);

    await waitFor(() => expect(checkbox).toBeChecked());
    expect(fetcher).toHaveBeenCalledWith("/api/user/availability", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ availableAsReviewer: true }),
    });
    expect(screen.getByRole("status")).toHaveTextContent("available to act as a security reviewer");
  });

  it("shows the API error and leaves the toggle unchanged", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ error: "Storage is down", code: "AUTH_STORE_UNAVAILABLE" }, 503));
    render(<ReviewerAvailabilityToggle initialAvailable={false} fetcher={fetcher as unknown as typeof fetch} />);

    await user.click(screen.getByTestId("reviewer-availability-checkbox"));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Storage is down"));
    expect(screen.getByTestId("reviewer-availability-checkbox")).not.toBeChecked();
  });
});

describe("InboxRequestActions reviewer opt-in (Phase P4)", () => {
  it("requires the checkbox for a developer before accepting", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ ok: true, request: { id: "rr-1", status: "ACCEPTED" } }));
    const onResponded = vi.fn();
    render(
      <InboxRequestActions
        requestId="rr-1"
        reviewerUsername="dev1"
        viewerRole="developer"
        fetcher={fetcher as unknown as typeof fetch}
        onResponded={onResponded}
      />,
    );

    const accept = screen.getByRole("button", { name: /Accept review request from @dev1/i });
    expect(accept).toBeDisabled();
    expect(screen.getByTestId("reviewer-opt-in-required")).toBeInTheDocument();

    await user.click(screen.getByTestId("reviewer-opt-in-checkbox"));
    expect(accept).toBeEnabled();

    await user.click(accept);

    await waitFor(() => expect(onResponded).toHaveBeenCalledWith("ACCEPTED"));
    expect(fetcher).toHaveBeenCalledWith("/api/reviewer-requests/rr-1/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ availableAsReviewer: true }),
    });
  });

  it("lets a security reviewer accept without the checkbox", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () => jsonResponse({ ok: true, request: { id: "rr-2", status: "ACCEPTED" } }));
    render(
      <InboxRequestActions
        requestId="rr-2"
        reviewerUsername="rev1"
        viewerRole="security_reviewer"
        fetcher={fetcher as unknown as typeof fetch}
        onResponded={vi.fn()}
      />,
    );

    const accept = screen.getByRole("button", { name: /Accept review request from @rev1/i });
    expect(accept).toBeEnabled();
    await user.click(accept);

    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    const [, init] = vi.mocked(fetcher).mock.calls[0];
    expect(init?.body).toBeUndefined();
  });

  it("surfaces the API error (e.g. the 403 opt-in gate) instead of silently failing", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(async () =>
      jsonResponse({ error: "A developer must tick the opt-in checkbox.", code: "REVIEWER_OPT_IN_REQUIRED" }, 403),
    );
    render(
      <InboxRequestActions
        requestId="rr-3"
        reviewerUsername="dev1"
        viewerRole="developer"
        fetcher={fetcher as unknown as typeof fetch}
        onResponded={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("reviewer-opt-in-checkbox"));
    await user.click(screen.getByRole("button", { name: /Accept review request from @dev1/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/must tick the opt-in/i));
  });
});
