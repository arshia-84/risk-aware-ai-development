import { describe, expect, it, vi } from "vitest";
import type { GeneratedFile } from "../../lib/ai/codeGenerator";
import { createStaticChecker } from "../../lib/sandbox/staticCheck";

const valid: GeneratedFile[] = [{ path: "src/module.ts", kind: "implementation", content: 'export const value = "ok";\n' }, { path: "tests/module.test.ts", kind: "test", content: 'import { it } from "vitest"; it("works", () => {});\n' }];

describe("offline static checks", () => {
  it("actually parses TypeScript with bundled Tree-sitter and reports Semgrep as skipped", async () => {
    const command = vi.fn().mockResolvedValue({ exitCode: null, stdout: "", stderr: "", error: "ENOENT" });
    const result = await createStaticChecker({ command }).check({ files: valid });
    expect(result.status).toBe("PASS");
    expect(result.treeSitter.status).toBe("PASS");
    expect(result.semgrep.status).toBe("SKIPPED");
    expect(result.semgrep.reason).toContain("Semgrep is unavailable");
  });

  it("reports invalid syntax rather than passing", async () => {
    const result = await createStaticChecker({ semgrep: false }).check({ files: [{ ...valid[0], content: "export const value = ;" }] });
    expect(result.status).toBe("FAIL");
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "syntax-error", tool: "tree-sitter", line: 1 }));
  });

  it("detects unsafe eval, Function constructors, shell calls, weak hashes and dynamic SQL", async () => {
    const result = await createStaticChecker({ semgrep: false }).check({ files: [{ ...valid[0], content: 'eval("x"); new Function("return 1"); child_process.exec("ls"); crypto.createHash("md5"); db.query("SELECT " + input); db.execute(`SELECT ${input}`);' }] });
    expect(result.status).toBe("FAIL");
    expect(result.findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining(["unsafe-eval", "unsafe-shell", "weak-hash", "sql-concatenation"]));
  });

  it("does not flag parameterized SQL", async () => {
    const result = await createStaticChecker({ semgrep: false }).check({ files: [{ ...valid[0], content: 'db.query("SELECT * FROM records WHERE id = $1", [input]);' }] });
    expect(result.status).toBe("PASS");
  });

  it("reports Semgrep findings when the optional CLI is available", async () => {
    const command = vi.fn().mockResolvedValueOnce({ exitCode: 0, stdout: "1.0", stderr: "" }).mockResolvedValueOnce({ exitCode: 1, stdout: JSON.stringify({ results: [{ check_id: "raad-unsafe-eval", extra: { severity: "ERROR", message: "unsafe" }, path: "/tmp/src/module.ts", start: { line: 2 } }], errors: [] }), stderr: "" });
    const result = await createStaticChecker({ command }).check({ files: valid });
    expect(result.status).toBe("FAIL");
    expect(result.semgrep.status).toBe("FAIL");
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "raad-unsafe-eval", tool: "semgrep", line: 2 }));
    expect(command.mock.calls[1][1]).toContain("--metrics=off");
  });

  it("does not claim a static pass when Tree-sitter failed", async () => {
    const result = await createStaticChecker({ semgrep: false, treeSitter: async () => ({ status: "ERROR", findings: [], reason: "WASM unavailable" }) }).check({ files: valid });
    expect(result.status).toBe("ERROR");
    expect(result.treeSitter.reason).toBe("WASM unavailable");
  });
});
