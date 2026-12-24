import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CodeDiff, detectLanguage } from "@/components/editor/CodeDiff";

const SAMPLE_FILES = [
  {
    path: "src/app/api/auth/route.ts",
    content: "export async function POST() {\n  return Response.json({ ok: true });\n}",
    originalContent: "export async function POST() {\n  return Response.json({ ok: false });\n}",
    kind: "implementation" as const,
  },
  {
    path: "tests/auth.test.ts",
    content: "import { describe, it, expect } from 'vitest';",
    originalContent: "",
    kind: "test" as const,
  },
];

const SAMPLE_UNIFIED_DIFF = [
  "--- /dev/null",
  "+++ b/src/app/api/auth/route.ts",
  "@@ -0,0 +1,3 @@",
  "+export async function POST() {",
  "+  return Response.json({ ok: true });",
  "+}",
].join("\n");

describe("CodeDiff Monaco viewer component", () => {
  it("detects languages from file extensions", () => {
    expect(detectLanguage("src/app/page.tsx")).toBe("typescript");
    expect(detectLanguage("scripts/check.mjs")).toBe("javascript");
    expect(detectLanguage("prisma/schema.sql")).toBe("sql");
    expect(detectLanguage("notes.md")).toBe("markdown");
  });

  it("renders code in fallback mode, switches files & views, copies, and downloads", async () => {
    const user = userEvent.setup();
    const onCopy = vi.fn();
    const onDownload = vi.fn();

    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const createObjectURL = vi.fn(() => "blob:mock-download");
    const revokeObjectURL = vi.fn();
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    try {
      render(
        <CodeDiff
          taskId="task-auth"
          taskTitle="JWT Auth Route"
          files={SAMPLE_FILES}
          unifiedDiff={SAMPLE_UNIFIED_DIFF}
          forceFallback={true}
          onCopy={onCopy}
          onDownload={onDownload}
        />,
      );

      expect(screen.getByTestId("code-diff-viewer")).toBeInTheDocument();
      expect(screen.getByTestId("monaco-fallback-badge")).toBeInTheDocument();
      // Because SAMPLE_FILES includes originalContent, viewer defaults to Diff view
      expect(screen.getByTestId("fallback-diff-view")).toBeInTheDocument();

      // Switch to Code view and verify source lines render
      await user.click(screen.getByRole("tab", { name: /^Code$/i }));
      expect(screen.getByTestId("fallback-code-view")).toHaveTextContent("Response.json({ ok: true })");

      // Switch to second file tab
      await user.click(screen.getByRole("tab", { name: /tests\/auth\.test\.ts/i }));
      expect(screen.getByTestId("fallback-code-view")).toHaveTextContent("vitest");

      // Switch back to first file and toggle Diff mode
      await user.click(screen.getByRole("tab", { name: /src\/app\/api\/auth\/route\.ts/i }));
      await user.click(screen.getByRole("tab", { name: /^Diff$/i }));
      expect(screen.getByTestId("fallback-diff-view")).toBeInTheDocument();

      // Toggle Unified Diff mode
      await user.click(screen.getByRole("tab", { name: /^Unified$/i }));
      expect(screen.getByTestId("fallback-unified-diff")).toHaveTextContent("+export async function POST()");

      // Copy interaction
      await user.click(screen.getByRole("button", { name: /Copy task-auth\.diff|Copy src\/app\/api\/auth\/route\.ts/i }));
      expect(writeText).toHaveBeenCalledWith(SAMPLE_UNIFIED_DIFF);
      expect(onCopy).toHaveBeenCalledWith(SAMPLE_UNIFIED_DIFF, "src/app/api/auth/route.ts");
      expect(screen.getByRole("button", { name: /Copy/i })).toHaveTextContent(/Copied/i);

      // Download interaction
      await user.click(screen.getByRole("button", { name: /Download src\/app\/api\/auth\/route\.ts/i }));
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(onDownload).toHaveBeenCalledWith("task-auth.diff");
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it("displays a visible GitHub PR link and status badge when PR URL is available", () => {
    render(
      <CodeDiff
        taskId="task-health"
        taskTitle="Health Endpoint"
        fileName="src/app/api/health/route.ts"
        modifiedCode="export function GET() { return Response.json({ ok: true }); }"
        prUrl="https://github.com/acme/demo/pull/17"
        prStatus="READY · PR #17"
        prDraft={false}
        forceFallback={true}
      />,
    );

    const prLink = screen.getByTestId("pr-link");
    expect(prLink).toHaveAttribute("href", "https://github.com/acme/demo/pull/17");
    expect(prLink).toHaveTextContent(/Open Pull Request/i);
    expect(screen.getByTestId("pr-status-badge")).toHaveTextContent("READY · PR #17");
  });

  it("surfaces explicit non-silent githubNotice when GITHUB_TOKEN is missing", () => {
    render(
      <CodeDiff
        taskId="task-billing"
        taskTitle="Stripe Billing Webhook"
        fileName="src/app/api/webhooks/stripe/route.ts"
        modifiedCode="export function POST() { return new Response(); }"
        prStatus="PR not opened"
        githubNotice="GITHUB_TOKEN is missing or placeholder — set GITHUB_TOKEN to open real pull requests."
        forceFallback={true}
      />,
    );

    expect(screen.getByTestId("github-notice")).toHaveTextContent(/GITHUB_TOKEN is missing/i);
    expect(screen.queryByTestId("pr-link")).not.toBeInTheDocument();
  });
});
