import { describe, expect, it } from "vitest";
import { createReviewableDiff } from "../../lib/autonomy/diff";

const files = [{ path: "src/module.ts", kind: "implementation" as const, content: "export const value = 2;\n" }];

describe("reviewable diff", () => {
  it("marks new files and emits a unified patch", () => {
    const diff = createReviewableDiff(files);
    expect(diff).toContain("diff --git a/src/module.ts b/src/module.ts");
    expect(diff).toContain("new file mode 100644");
    expect(diff).toContain("--- /dev/null");
    expect(diff).toContain("+++ b/src/module.ts");
    expect(diff).toContain("+export const value = 2;");
  });

  it("compares against supplied base files", () => {
    const diff = createReviewableDiff(files, { "src/module.ts": "export const value = 1;\n" });
    expect(diff).toContain("--- a/src/module.ts");
    expect(diff).toContain("-export const value = 1;");
    expect(diff).toContain("+export const value = 2;");
    expect(diff).not.toContain("new file mode");
  });

  it("returns an empty diff for unchanged files", () => {
    expect(createReviewableDiff(files, { "src/module.ts": files[0].content })).toBe("");
  });
});
