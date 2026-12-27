// GuideTour: the floating Help button + step-by-step walkthrough modal.
import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { GuideTour } from "@/components/guide/GuideTour";
import { GUIDE_OPEN_EVENT, openGuide } from "@/components/guide/guideEvents";

// jsdom lacks matchMedia; framer-motion's useReducedMotion degrades gracefully
// but the guard keeps the suite hermetic.
if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
}

let pathnameValue = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameValue,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

function setSeen(value: boolean) {
  if (value) window.localStorage.setItem("raaid.guide.seen", "1");
  else window.localStorage.removeItem("raaid.guide.seen");
}

beforeEach(() => {
  pathnameValue = "/";
  // Suppress the 600ms auto-open for the manual-interaction tests.
  setSeen(true);
});

afterEach(() => {
  window.localStorage.clear();
});

describe("GuideTour trigger", () => {
  it("renders the floating Help button on app routes", () => {
    render(<GuideTour />);
    expect(screen.getByRole("button", { name: "Help & guide" })).toBeInTheDocument();
  });

  it("hides the Help button on the sign-in / sign-up routes", () => {
    pathnameValue = "/login";
    render(<GuideTour />);
    const button = screen.getByTestId("guide-help-button");
    expect(button).toHaveClass("hidden");
  });
});

describe("GuideTour dialog", () => {
  it("opens to step 1 when the Help button is clicked", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Step 1 of 8/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Let AI Build/i })).toBeInTheDocument();
  });

  it("advances with Next and returns with Back", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));

    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    expect(screen.getByText(/Step 2 of 8/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Start a new analysis/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(screen.getByText(/Step 1 of 8/i)).toBeInTheDocument();
  });

  it("renders a CTA link on steps that have one", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));
    // Step 2 (analyze) has a CTA to /dashboard/new.
    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));

    const cta = screen.getByRole("link", { name: /Open new analysis/i });
    expect(cta).toHaveAttribute("href", "/dashboard/new");
  });

  it("finishes on the last step and marks the guide seen", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));

    // Advance to the final step.
    for (let i = 1; i < 8; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    }
    expect(screen.getByText(/Step 8 of 8/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Get started/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("raaid.guide.seen")).toBe("1");
  });

  it("closes on Escape", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Skip guide closes the dialog and records seen", () => {
    render(<GuideTour />);
    fireEvent.click(screen.getByRole("button", { name: "Help & guide" }));

    fireEvent.click(screen.getByRole("button", { name: "Skip guide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("raaid.guide.seen")).toBe("1");
  });

  it("opens via the openGuide() window event (header Help button path)", async () => {
    render(<GuideTour />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    openGuide();
    // openGuide dispatches a window event outside React's batching, so the
    // resulting state update needs to flush before the dialog renders.
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // The raw event name works the same way (e.g. dispatched from anywhere).
    window.dispatchEvent(new CustomEvent(GUIDE_OPEN_EVENT));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
  });

  it("auto-opens once on the first dashboard visit", async () => {
    setSeen(false);
    pathnameValue = "/dashboard";
    render(<GuideTour />);

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument(), { timeout: 2000 });
    expect(screen.getByText(/Step 1 of 8/i)).toBeInTheDocument();
  });

  it("does not auto-open once already seen", async () => {
    setSeen(true);
    pathnameValue = "/dashboard";
    render(<GuideTour />);

    // Give the (suppressed) timer a chance to fire — it must not open.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
