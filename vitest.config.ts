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
          setupFiles: ["./tests/setup/node.ts"],
          // next-auth (ESM) imports `next/server`, which Node's native ESM loader
          // cannot resolve (next has no exports map). Inline it so Vite resolves it.
          server: { deps: { inline: [/next-auth/, /@auth\/core/] } },
          include: [
            "tests/risk/**/*.test.ts",
            "tests/governance/**/*.test.ts",
            "tests/ai/**/*.test.ts",
            "tests/api/**/*.test.ts",
            "tests/security/**/*.test.ts",
            "tests/e2e/**/*.test.ts",
            "tests/auth/**/*.test.ts",
            "tests/handoff/**/*.test.ts",
            "tests/workers/**/*.test.ts",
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
          setupFiles: ["./tests/setup/node.ts", "./tests/setup/dom.ts"],
          globals: false,
        },
      },
    ],
  },
});
