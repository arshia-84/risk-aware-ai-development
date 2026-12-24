import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const alias = {
  "@": path.resolve(root, "./src"),
  "@lib": path.resolve(root, "./lib"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    globals: false,
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: [
            "tests/risk/**/*.test.ts",
            "tests/autonomy/**/*.test.ts",
            "tests/governance/**/*.test.ts",
            "tests/vcs/**/*.test.ts",
            "tests/api/**/*.test.ts",
            "tests/security/**/*.test.ts",
            "tests/e2e/**/*.test.ts",
          ],
          globals: false,
        },
      },
      {
        resolve: { alias },
        test: {
          name: "components",
          environment: "jsdom",
          include: ["tests/components/**/*.test.tsx"],
          setupFiles: ["./tests/setup/dom.ts"],
          globals: false,
        },
      },
    ],
  },
});
