import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Language, Parser, type Node as SyntaxNode } from "web-tree-sitter";
import { isArtifactPath } from "../autonomy/artifacts";
import type { GeneratedFile } from "../ai/codeGenerator";
import { runCommand, type CommandRunner } from "./command";
import type { SandboxInput, StaticChecker, StaticCheckResult, StaticFinding } from "./types";

let parserLanguages: Promise<{ typescript: Language; tsx: Language }> | undefined;

/**
 * Resolves a package-internal file (WASM grammars) without depending on
 * `createRequire` behaving at runtime.
 *
 * Phase 5 finding: webpack cannot statically parse
 * `createRequire(path.join(process.cwd(), ...))` ("module.createRequire failed
 * parsing argument") and substitutes a stub returning `undefined` in the
 * bundled server chunk, which made every Next-served execution report a
 * Tree-sitter ERROR. The filesystem-first resolution below works identically
 * under Vitest (repo root), `next start` (repo root), and the standalone
 * Docker layout (cwd = app root containing node_modules + traced WASM files,
 * see `outputFileTracingIncludes` in next.config.ts).
 */
function resolvePackageFile(packageFile: string): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(dir, "node_modules", packageFile);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    if (typeof createRequire === "function") {
      const requireFromWorkspace = createRequire(path.join(process.cwd(), "package.json"));
      if (requireFromWorkspace && typeof requireFromWorkspace.resolve === "function") {
        return requireFromWorkspace.resolve(packageFile);
      }
    }
  } catch {
    // fall through to the conventional path; loaders will error honestly
  }
  return path.join(process.cwd(), "node_modules", packageFile);
}

async function loadLanguages() {
  parserLanguages ??= (async () => {
    await Parser.init({ locateFile: (file: string) => resolvePackageFile(`web-tree-sitter/${file}`) });
    const [typescript, tsx] = await Promise.all([
      Language.load(resolvePackageFile("tree-sitter-typescript/tree-sitter-typescript.wasm")),
      Language.load(resolvePackageFile("tree-sitter-typescript/tree-sitter-tsx.wasm")),
    ]);
    return { typescript, tsx };
  })();
  return parserLanguages;
}

function finding(rule: string, message: string, file: string, node: SyntaxNode): StaticFinding {
  return { rule, tool: "tree-sitter", severity: "ERROR", message, path: file, line: node.startPosition.row + 1 };
}

function firstArgument(node: SyntaxNode): SyntaxNode | null {
  return node.childForFieldName("arguments")?.namedChildren[0] ?? null;
}

function callName(node: SyntaxNode): string {
  return (node.childForFieldName("function") ?? node.childForFieldName("constructor"))?.text.replace(/\s/g, "") ?? "";
}

function containsDynamicSql(node: SyntaxNode): boolean {
  if (node.type === "template_string") return node.namedChildren.some((child) => child?.type === "template_substitution");
  if (node.type === "binary_expression") {
    const operator = node.children.find((child) => child?.text === "+");
    if (operator && (node.namedChildren.some((child) => child?.type === "string" || child?.type === "template_string"))) return true;
    return node.namedChildren.some((child) => child && containsDynamicSql(child));
  }
  return false;
}

function scanTree(file: GeneratedFile, tree: SyntaxNode): StaticFinding[] {
  const findings: StaticFinding[] = [];
  if (tree.hasError) {
    const errors = tree.descendantsOfType(["ERROR"]).filter((node): node is SyntaxNode => node !== null);
    const missing = tree.descendantsOfType(["program"]).flatMap((node) => node ? collectMissing(node) : []);
    for (const node of [...errors, ...missing].slice(0, 10)) {
      findings.push(finding("syntax-error", "Tree-sitter detected invalid syntax", file.path, node));
    }
    if (findings.length === 0) findings.push(finding("syntax-error", "Tree-sitter detected invalid syntax", file.path, tree));
  }

  for (const node of tree.descendantsOfType(["call_expression", "new_expression"])) {
    if (!node) continue;
    const name = callName(node);
    const argument = firstArgument(node);
    if (name === "eval" || name === "globalThis.eval" || (node.type === "new_expression" && (name === "Function" || name === "globalThis.Function"))) {
      findings.push(finding("unsafe-eval", "Dynamic code evaluation is not allowed", file.path, node));
    }
    if (/^(?:child_process\.|node:child_process\.)?(?:exec|execSync)$/.test(name)) {
      findings.push(finding("unsafe-shell", "Shell execution is not allowed in generated code", file.path, node));
    }
    if (/\.(?:query|execute|raw)\s*$/.test(name) && argument && containsDynamicSql(argument)) {
      findings.push(finding("sql-concatenation", "Use bound SQL parameters instead of string concatenation/interpolation", file.path, node));
    }
    if (/^(?:crypto\.)?createHash$/.test(name) && argument && /["'](?:md5|sha1)["']/i.test(argument.text)) {
      findings.push(finding("weak-hash", "MD5/SHA1 are not acceptable security hashes", file.path, node));
    }
  }
  return findings;
}

function collectMissing(node: SyntaxNode): SyntaxNode[] {
  const results: SyntaxNode[] = [];
  const stack = [node];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.isMissing) results.push(current);
    for (const child of current.children) if (child) stack.push(child);
  }
  return results;
}

async function treeSitterCheck(files: readonly GeneratedFile[]) {
  if (files.length === 0) return { status: "SKIPPED" as const, findings: [], reason: "No files were supplied for static analysis" };
  try {
    const languages = await loadLanguages();
    const findings: StaticFinding[] = [];
    for (const file of files) {
      const parser = new Parser();
      try {
        parser.setLanguage(file.path.endsWith(".tsx") ? languages.tsx : languages.typescript);
        const tree = parser.parse(file.content);
        if (!tree) throw new Error(`Could not parse ${file.path}`);
        try { findings.push(...scanTree(file, tree.rootNode)); } finally { tree.delete(); }
      } finally {
        parser.delete();
      }
    }
    return { status: findings.length ? "FAIL" as const : "PASS" as const, findings };
  } catch (error) {
    return { status: "ERROR" as const, findings: [], reason: error instanceof Error ? error.message : String(error) };
  }
}

interface SemgrepResult { results?: Array<{ check_id?: string; extra?: { severity?: string; message?: string }; path?: string; start?: { line?: number } }>; errors?: unknown[] }

async function semgrepCheck(files: readonly GeneratedFile[], command: CommandRunner, enabled: boolean) {
  if (!enabled) return { status: "SKIPPED" as const, reason: "Semgrep is disabled; offline Tree-sitter checks still run", findings: [] };
  const version = await command("semgrep", ["--version"], { timeoutMs: 5_000 });
  if (version.exitCode !== 0) return { status: "SKIPPED" as const, reason: "Semgrep is unavailable; offline Tree-sitter checks still run", findings: [] };

  const directory = await mkdtemp(path.join(tmpdir(), "raad-semgrep-"));
  try {
    for (const file of files) {
      const target = path.join(directory, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content, { mode: 0o644 });
    }
    const rules = path.join(process.cwd(), "lib", "sandbox", "semgrep.yml");
    const result = await command("semgrep", ["scan", "--config", rules, "--json", "--metrics=off", "--disable-version-check", "--no-rewrite-rule-ids", "--error", "--quiet", directory], {
      timeoutMs: 30_000,
      env: { ...process.env, SEMGREP_SEND_METRICS: "off", SEMGREP_ENABLE_VERSION_CHECK: "0", NO_COLOR: "1" },
    });
    if (result.timedOut || result.error || result.exitCode === null) return { status: "ERROR" as const, reason: result.error ?? "Semgrep timed out", findings: [] };
    let parsed: SemgrepResult;
    try { parsed = JSON.parse(result.stdout) as SemgrepResult; } catch { return { status: "ERROR" as const, reason: "Semgrep returned invalid JSON", findings: [] }; }
    if (parsed.errors?.length) return { status: "ERROR" as const, reason: "Semgrep reported scan errors", findings: [] };
    const findings: StaticFinding[] = (parsed.results ?? []).map((item) => ({
      rule: item.check_id ?? "semgrep",
      tool: "semgrep",
      severity: "ERROR",
      message: item.extra?.message ?? "Semgrep finding",
      path: item.path ? path.relative(directory, item.path) : undefined,
      line: item.start?.line,
    }));
    if (findings.length) return { status: "FAIL" as const, findings };
    if (result.exitCode !== 0) return { status: "ERROR" as const, reason: result.stderr || `Semgrep exited ${result.exitCode}`, findings: [] };
    return { status: "PASS" as const, findings };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export interface StaticCheckerOptions {
  command?: CommandRunner;
  semgrep?: boolean;
  treeSitter?: (files: readonly GeneratedFile[]) => Promise<{ status: "PASS" | "FAIL" | "SKIPPED" | "ERROR"; findings: StaticFinding[]; reason?: string }>;
}

export function createStaticChecker(options: StaticCheckerOptions = {}): StaticChecker {
  return {
    async check(input: SandboxInput): Promise<StaticCheckResult> {
      if (input.files.some((file) => !isArtifactPath(file.path))) throw new Error("Unsafe artifact path supplied to static checker");
      const tree = await (options.treeSitter ?? treeSitterCheck)(input.files);
      const semgrep = await semgrepCheck(input.files, options.command ?? runCommand, options.semgrep ?? process.env.SEMGREP_ENABLED !== "false");
      const findings = [...tree.findings, ...semgrep.findings];
      let status: StaticCheckResult["status"] = "PASS";
      if (tree.status === "FAIL" || semgrep.status === "FAIL") status = "FAIL";
      else if (tree.status === "ERROR" || semgrep.status === "ERROR") status = "ERROR";
      else if (tree.status === "SKIPPED") status = "SKIPPED";
      return {
        status,
        treeSitter: { status: tree.status, ...(tree.reason ? { reason: tree.reason } : {}) },
        semgrep: { status: semgrep.status, ...(semgrep.reason ? { reason: semgrep.reason } : {}) },
        findings,
      };
    },
  };
}

export const staticChecker = createStaticChecker();

export function runStaticChecks(input: SandboxInput, options: StaticCheckerOptions = {}): Promise<StaticCheckResult> {
  return createStaticChecker(options).check(input);
}
