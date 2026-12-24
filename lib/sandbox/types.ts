import type { GeneratedFile } from "../ai/codeGenerator";

export type CheckStatus = "PASS" | "FAIL" | "SKIPPED" | "ERROR";

export interface CoverageMetric {
  total: number;
  covered: number;
  skipped: number;
  pct: number;
}

export interface CoverageSummary {
  lines: CoverageMetric;
  statements: CoverageMetric;
  functions: CoverageMetric;
  branches: CoverageMetric;
}

export interface TestRunResult {
  status: CheckStatus;
  mode: "docker" | "fallback";
  stdout: string;
  stderr: string;
  exitCode: number | null;
  coverage: CoverageSummary | null;
  reason?: string;
  timedOut?: boolean;
}

export interface StaticFinding {
  rule: string;
  tool: "tree-sitter" | "semgrep";
  severity: "ERROR" | "WARNING";
  message: string;
  path?: string;
  line?: number;
}

export interface StaticToolResult {
  status: CheckStatus;
  reason?: string;
}

export interface StaticCheckResult {
  status: CheckStatus;
  treeSitter: StaticToolResult;
  semgrep: StaticToolResult;
  findings: StaticFinding[];
}

export interface VerificationReport {
  status: CheckStatus;
  static: StaticCheckResult;
  tests: TestRunResult;
  unimplementedGuardrails?: string[];
}

export interface SandboxInput {
  files: readonly GeneratedFile[];
  guardrails?: readonly string[];
}

export interface SandboxRunner {
  run(input: SandboxInput): Promise<TestRunResult>;
}

export interface StaticChecker {
  check(input: SandboxInput): Promise<StaticCheckResult>;
}

export function combineVerification(staticCheck: StaticCheckResult, tests: TestRunResult, unimplementedGuardrails: readonly string[] = []): VerificationReport {
  let status: CheckStatus = "PASS";
  if (staticCheck.status === "FAIL" || tests.status === "FAIL") status = "FAIL";
  else if (staticCheck.status === "ERROR" || tests.status === "ERROR") status = "ERROR";
  else if (staticCheck.status === "SKIPPED" || tests.status === "SKIPPED" || unimplementedGuardrails.length) status = "SKIPPED";
  return { status, static: staticCheck, tests, ...(unimplementedGuardrails.length ? { unimplementedGuardrails: [...unimplementedGuardrails] } : {}) };
}
