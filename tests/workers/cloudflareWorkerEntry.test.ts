// Contract between the Cloudflare deployment and the Prisma factory.
//
// workerd forbids Wasm code generation at request time, so Prisma's Query
// Compiler has to arrive as a pre-compiled module from a static `.wasm` import
// in the Worker entry point (see cloudflare/worker.ts). These assertions keep
// that wiring — entry file, global name, wrangler `main` — from drifting away
// from `lib/prisma.ts`, which would only fail at runtime on the first query
// (production signup).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = process.cwd();

async function readRepoFile(relativePath: string): Promise<string> {
  return readFile(path.join(repoRoot, relativePath), "utf8");
}

describe("cloudflare/worker.ts", () => {
  it("statically imports the Query Compiler .wasm and publishes it for lib/prisma.ts", async () => {
    const entry = await readRepoFile("cloudflare/worker.ts");

    expect(entry).toContain('from "./query_compiler_bg.postgresql.wasm"');
    expect(entry).toContain("globalThis.__PRISMA_QUERY_COMPILER_WASM__ = queryCompilerWasm");
    // The generated OpenNext handler must still be the default export.
    expect(entry).toContain('from "../.open-next/worker.js"');
    expect(entry).toContain("export default openNextWorker");
  });

  it("uses the same global that lib/prisma.ts reads", async () => {
    const [entry, prismaFactory] = await Promise.all([
      readRepoFile("cloudflare/worker.ts"),
      readRepoFile("lib/prisma.ts"),
    ]);

    expect(entry).toContain("__PRISMA_QUERY_COMPILER_WASM__");
    expect(prismaFactory).toContain("globalThis.__PRISMA_QUERY_COMPILER_WASM__");
  });

  it("is the Worker entry point declared in wrangler.jsonc", async () => {
    const wranglerConfig = await readRepoFile("wrangler.jsonc");

    expect(wranglerConfig).toMatch(/"main"\s*:\s*"cloudflare\/worker\.ts"/);
  });
});
