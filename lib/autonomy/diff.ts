import { createTwoFilesPatch } from "diff";
import type { GeneratedFile } from "../ai/codeGenerator";

/** Git-style unified diff. Missing base files are explicitly marked as additions. */
export function createReviewableDiff(
  files: readonly GeneratedFile[],
  baseFiles: Readonly<Record<string, string>> = {},
): string {
  const patches: string[] = [];
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path, "en"))) {
    const existing = Object.prototype.hasOwnProperty.call(baseFiles, file.path);
    const before = existing ? baseFiles[file.path] : "";
    if (existing && before === file.content) continue;

    const patch = createTwoFilesPatch(
      existing ? `a/${file.path}` : "/dev/null",
      `b/${file.path}`,
      before,
      file.content,
      "",
      "",
      { context: 3 },
    ).replace(/\t(?=\n|$)/g, "");

    const header = `diff --git a/${file.path} b/${file.path}`;
    const mode = existing ? "" : "new file mode 100644\n";
    patches.push(`${header}\n${mode}${patch}`);
  }
  return patches.join("\n");
}
