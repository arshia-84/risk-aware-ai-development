import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GeneratedFile } from "../../lib/ai/codeGenerator";
import type { CommandRunner } from "../../lib/sandbox/command";
import { createSandboxRunner } from "../../lib/sandbox/runner";

const files: GeneratedFile[] = [{ path: "src/module.ts", kind: "implementation", content: "export const value = 1;" }, { path: "tests/module.test.ts", kind: "test", content: 'import { it } from "vitest"; it("works", () => {});' }];
const ok = { exitCode: 0, stdout: "", stderr: "" };

function outputPath(args: string[]): string {
  const mount = args.find((argument) => argument.startsWith("type=bind,") && argument.endsWith(",dst=/output"));
  if (!mount) throw new Error("output mount missing");
  return mount.split(",")[1].slice(4);
}

describe("Docker sandbox and explicit fallback", () => {
  it("reports SKIPPED when Docker is unavailable and never executes host code", async () => {
    const command = vi.fn<CommandRunner>().mockResolvedValue({ exitCode: null, stdout: "", stderr: "", error: "ENOENT" });
    const result = await createSandboxRunner({ mode: "auto", command }).run({ files });
    expect(result.status).toBe("SKIPPED");
    expect(result.mode).toBe("fallback");
    expect(result.exitCode).toBeNull();
    expect(result.coverage).toBeNull();
    expect(result.reason).toContain("Docker is unavailable");
    expect(command).toHaveBeenCalledOnce();
    expect(command.mock.calls[0][0]).toBe("docker");
  });

  it("supports explicit offline and strict docker-only modes", async () => {
    const command = vi.fn<CommandRunner>().mockResolvedValue({ exitCode: null, stdout: "", stderr: "" });
    expect((await createSandboxRunner({ mode: "offline", command }).run({ files })).status).toBe("SKIPPED");
    expect(command).not.toHaveBeenCalled();
    expect((await createSandboxRunner({ mode: "docker-only", command }).run({ files })).status).toBe("ERROR");
  });

  it("does not silently pull an absent image", async () => {
    const command = vi.fn<CommandRunner>().mockResolvedValueOnce(ok).mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "No such image" });
    const result = await createSandboxRunner({ mode: "auto", command }).run({ files });
    expect(result.status).toBe("SKIPPED");
    expect(result.reason).toContain("Pre-pull");
    expect(command).toHaveBeenCalledTimes(2);
  });

  it("runs Vitest with network disabled and captures stdout, stderr and coverage", async () => {
    const command = vi.fn<CommandRunner>().mockImplementation(async (_binary, args) => {
      if (args[0] === "run") {
        const output = outputPath(args);
        await mkdir(path.join(output, "coverage"), { recursive: true });
        await writeFile(path.join(output, "coverage", "coverage-summary.json"), JSON.stringify({ total: { lines: { total: 2, covered: 2, skipped: 0, pct: 100 }, statements: { total: 2, covered: 2, skipped: 0, pct: 100 }, functions: { total: 1, covered: 1, skipped: 0, pct: 100 }, branches: { total: 0, covered: 0, skipped: 0, pct: 100 } } }));
        return { exitCode: 0, stdout: "1 passed", stderr: "notice" };
      }
      return ok;
    });
    const result = await createSandboxRunner({ mode: "auto", command }).run({ files });
    expect(result.status).toBe("PASS");
    expect(result.stdout).toBe("1 passed");
    expect(result.stderr).toBe("notice");
    expect(result.exitCode).toBe(0);
    expect(result.coverage?.lines.pct).toBe(100);
    const args = command.mock.calls[2][1];
    expect(args).toEqual(expect.arrayContaining(["--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "512m", "--cpus", "1", "--user", "65534:65534", "--coverage"]));
    expect(args).toContain("tests/module.test.ts");
    expect(args).toContain("/node_modules/vitest/vitest.mjs");
  });

  it("distinguishes test failures from Docker infrastructure errors", async () => {
    const command = vi.fn<CommandRunner>().mockResolvedValueOnce(ok).mockResolvedValueOnce(ok).mockResolvedValueOnce({ exitCode: 1, stdout: "failed", stderr: "assertion", });
    expect((await createSandboxRunner({ mode: "auto", command }).run({ files })).status).toBe("FAIL");
    command.mockResolvedValueOnce(ok).mockResolvedValueOnce(ok).mockResolvedValueOnce({ exitCode: 125, stdout: "", stderr: "docker error" });
    expect((await createSandboxRunner({ mode: "auto", command }).run({ files })).status).toBe("ERROR");
  });

  it("kills a timed-out container and reports ERROR", async () => {
    const command = vi.fn<CommandRunner>().mockResolvedValueOnce(ok).mockResolvedValueOnce(ok).mockResolvedValueOnce({ exitCode: null, stdout: "", stderr: "", timedOut: true }).mockResolvedValueOnce(ok);
    const result = await createSandboxRunner({ mode: "auto", command }).run({ files });
    expect(result.status).toBe("ERROR");
    expect(result.timedOut).toBe(true);
    expect(command.mock.calls[3][1].slice(0, 2)).toEqual(["rm", "-f"]);
  });

  it("rejects unsafe artifact paths before any Docker call", async () => {
    const command = vi.fn<CommandRunner>();
    await expect(createSandboxRunner({ command }).run({ files: [{ ...files[0], path: "src/../../evil.ts" }] })).rejects.toThrow("Unsafe artifact path");
    expect(command).not.toHaveBeenCalled();
  });
});
