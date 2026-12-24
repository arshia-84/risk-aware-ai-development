import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(root, "./src"),
      "@lib": path.resolve(root, "./lib"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Route handlers are exercised directly; no DOM needed.
    globals: false,
  },
});
