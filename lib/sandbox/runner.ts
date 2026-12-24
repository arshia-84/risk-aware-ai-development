import { randomUUID } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isArtifactPath } from "../autonomy/artifacts";
import { runCommand, type CommandRunner } from "./command";
import type { CoverageSummary, SandboxInput, SandboxRunner, TestRunResult } from "./types";

export type SandboxMode = "auto" | "docker-only" | "offline";

export interface SandboxOptions {
  mode?: SandboxMode;
  image?: string;
  nodeModules?: string;
  command?: CommandRunner;
  timeoutMs?: number;
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
}

const VITEST_CONFIG = `export default {
  cacheDir: "/tmp/vite-cache",
  test: {
    environment: "node",
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["json-summary", "text"],
      reportsDirectory: "/output/coverage",
      include: ["src/**"],
    },
  },
};
`;

function skipped(reason: string): TestRunResult {
  return { status: "SKIPPED", mode: "fallback", stdout: "", stderr: "", exitCode: null, coverage: null, reason };
}

function unavailable(mode: SandboxMode, reason: string): TestRunResult {
  if (mode === "docker-only") return { status: "ERROR", mode: "docker", stdout: "", stderr: "", exitCode: null, coverage: null, reason };
  return skipped(reason);
}

async function exists(location: string): Promise<boolean> {
  try { await access(location); return true; } catch { return false; }
}

function parseCoverage(value: unknown): CoverageSummary | null {
  if (!value || typeof value !== "object" || !("total" in value)) return null;
  const total = value.total;
  if (!total || typeof total !== "object") return null;
  const keys = ["lines", "statements", "functions", "branches"] as const;
  const coverage = {} as CoverageSummary;
  for (const key of keys) {
    const metric = (total as Record<string, unknown>)[key];
    if (!metric || typeof metric !== "object") return null;
    const values = metric as Record<string, unknown>;
    if (typeof values.total !== "number" || typeof values.covered !== "number" || typeof values.skipped !== "number" || typeof values.pct !== "number") return null;
    coverage[key] = { total: values.total, covered: values.covered, skipped: values.skipped, pct: values.pct };
  }
  return coverage;
}

async function readCoverage(output: string): Promise<CoverageSummary | null> {
  try {
    return parseCoverage(JSON.parse(await readFile(path.join(output, "coverage", "coverage-summary.json"), "utf8")));
  } catch {
    return null;
  }
}

export function createSandboxRunner(options: SandboxOptions = {}): SandboxRunner {
  const mode = options.mode ?? (process.env.SANDBOX_MODE as SandboxMode | undefined) ?? "auto";
  if (!["auto", "docker-only", "offline"].includes(mode)) throw new Error(`Invalid SANDBOX_MODE: ${mode}`);
  const image = options.image ?? process.env.SANDBOX_DOCKER_IMAGE ?? "node:22-alpine";
  const nodeModules = path.resolve(options.nodeModules ?? process.env.SANDBOX_NODE_MODULES ?? path.join(process.cwd(), "node_modules"));
  const command = options.command ?? runCommand;
  const timeoutMs = options.timeoutMs ?? 60_000;

  return {
    async run(input: SandboxInput): Promise<TestRunResult> {
      if (input.files.some((file) => !isArtifactPath(file.path))) throw new Error("Unsafe artifact path supplied to sandbox");
      const tests = input.files.filter((file) => file.kind === "test");
      if (tests.length === 0) return { status: "ERROR", mode: "fallback", stdout: "", stderr: "", exitCode: null, coverage: null, reason: "No test files were supplied" };
      if (mode === "offline") return skipped("Offline fallback: generated tests were not executed; untrusted code never runs on the host.");

      const docker = await command("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 5_000 });
      if (docker.exitCode !== 0) return unavailable(mode, "Docker is unavailable; generated tests were not executed. No host execution is performed.");
      const imageCheck = await command("docker", ["image", "inspect", image], { timeoutMs: 5_000 });
      if (imageCheck.exitCode !== 0) return unavailable(mode, `Docker image ${image} is not present; generated tests were not executed. Pre-pull it explicitly; no network is used by the runner.`);
      if (!await exists(path.join(nodeModules, "vitest", "vitest.mjs")) || !await exists(path.join(nodeModules, "@vitest", "coverage-v8"))) {
        return unavailable(mode, "Vitest and @vitest/coverage-v8 must be installed in node_modules before Docker verification.");
      }

      const directory = await mkdtemp(path.join(tmpdir(), "raad-sandbox-"));
      const workspace = path.join(directory, "workspace");
      const output = path.join(directory, "output");
      const container = `raad-sandbox-${randomUUID()}`;
      try {
        await mkdir(workspace, { recursive: true, mode: 0o755 });
        await mkdir(output, { recursive: true, mode: 0o777 });
        await chmod(workspace, 0o755);
        await chmod(output, 0o777);
        for (const file of input.files) {
          const target = path.join(workspace, file.path);
          await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          await writeFile(target, file.content, { mode: 0o644 });
        }
        await writeFile(path.join(workspace, "package.json"), '{"private":true,"type":"module"}\n', { mode: 0o644 });
        await writeFile(path.join(workspace, "vitest.config.mjs"), VITEST_CONFIG, { mode: 0o644 });

        const result = await command("docker", [
          "run", "--rm", "--name", container,
          "--network", "none", "--read-only", "--cap-drop", "ALL",
          "--security-opt", "no-new-privileges", "--pids-limit", String(options.pidsLimit ?? 64),
          "--memory", options.memory ?? "512m", "--cpus", options.cpus ?? "1",
          "--user", "65534:65534", "--workdir", "/workspace",
          "--mount", `type=bind,src=${workspace},dst=/workspace,readonly`,
          "--mount", `type=bind,src=${nodeModules},dst=/node_modules,readonly`,
          "--mount", `type=bind,src=${output},dst=/output`,
          "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
          "--env", "HOME=/tmp", "--env", "CI=1", "--env", "NO_COLOR=1",
          image, "node", "/node_modules/vitest/vitest.mjs", "run", "--root", "/workspace",
          "--config", "/workspace/vitest.config.mjs", "--configLoader", "runner",
          "--coverage", "--reporter=default", ...tests.map((file) => file.path),
        ], { timeoutMs, maxOutputBytes: 256_000 });

        if (result.timedOut) await command("docker", ["rm", "-f", container], { timeoutMs: 5_000 });
        const coverage = await readCoverage(output);
        if (result.timedOut || result.error || result.exitCode === null || result.truncated || [125, 126, 127].includes(result.exitCode)) {
          return { status: "ERROR", mode: "docker", stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, coverage, timedOut: result.timedOut, reason: result.error ?? (result.timedOut ? "Docker test execution timed out" : result.truncated ? "Docker output exceeded the capture limit" : "Docker could not start the test container") };
        }
        return { status: result.exitCode === 0 ? "PASS" : "FAIL", mode: "docker", stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, coverage };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}

export const sandboxRunner = createSandboxRunner();

export function runSandbox(input: SandboxInput, options: SandboxOptions = {}): Promise<TestRunResult> {
  return createSandboxRunner(options).run(input);
}
