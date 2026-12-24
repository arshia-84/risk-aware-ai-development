import { spawn } from "node:child_process";

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string;
  truncated?: boolean;
}

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export type CommandRunner = (command: string, args: string[], options?: CommandOptions) => Promise<CommandResult>;

/** No shell interpolation. Kills the process group on timeout and bounds captured output. */
export const runCommand: CommandRunner = (command, args, options = {}) => new Promise((resolve) => {
  const limit = options.maxOutputBytes ?? 256_000;
  let stdout = "";
  let stderr = "";
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let truncated = false;
  let timedOut = false;
  let settled = false;
  let child: ReturnType<typeof spawn>;

  const capture = (chunk: Buffer, stream: "stdout" | "stderr") => {
    const text = chunk.toString("utf8");
    if (stream === "stdout") {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= limit) stdout += text;
      else if (stdout.length < limit) stdout += text.slice(0, Math.max(0, limit - Buffer.byteLength(stdout)));
    } else {
      stderrBytes += chunk.length;
      if (stderrBytes <= limit) stderr += text;
      else if (stderr.length < limit) stderr += text.slice(0, Math.max(0, limit - Buffer.byteLength(stderr)));
    }
    if (stdoutBytes > limit || stderrBytes > limit) truncated = true;
  };

  const finish = (result: CommandResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ ...result, truncated });
  };

  const timer = setTimeout(() => {
    timedOut = true;
    if (child?.pid && process.platform !== "win32") {
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    } else child?.kill("SIGKILL");
    finish({ exitCode: null, stdout, stderr, timedOut, error: "Command timed out" });
  }, options.timeoutMs ?? 30_000);

  try {
    child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk: Buffer) => capture(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => capture(chunk, "stderr"));
    child.on("error", (error) => finish({ exitCode: null, stdout, stderr, error: error.message }));
    child.on("close", (code) => finish({ exitCode: code, stdout, stderr, timedOut }));
  } catch (error) {
    finish({ exitCode: null, stdout, stderr, error: error instanceof Error ? error.message : String(error) });
  }
});
