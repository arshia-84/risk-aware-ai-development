#!/usr/bin/env node
// Materializes Prisma's PostgreSQL Query Compiler WASM as a real `.wasm` file
// for the Cloudflare Worker entry (`cloudflare/worker.ts`).
//
// Why a file is needed at all
// ---------------------------
// workerd cannot generate Wasm code while serving requests, so the Query
// Compiler has to reach the Worker through a *static* `.wasm` import that
// wrangler pre-compiles at deploy time (see the header of
// `cloudflare/worker.ts`). `@prisma/client` does not ship that binary on disk —
// it ships the same bytes base64-encoded (the module `lib/prisma.ts` compiles
// in Node) — so this script decodes them into
// `cloudflare/query_compiler_bg.postgresql.wasm`.
//
// The bytes therefore come from the exact `@prisma/client` version the app
// imports: the Worker can never run a Query Compiler that disagrees with
// Prisma's JS glue. The output is git-ignored and produced by
// `npm run prisma:wasm`, which `npm run build:worker` runs before the OpenNext
// build (and before `wrangler dev`/`wrangler deploy`, which bundle the entry).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(repoRoot, "cloudflare/query_compiler_bg.postgresql.wasm");

/** Wasm modules start with the magic bytes `\0asm` followed by version 1. */
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

async function readBase64Wasm() {
  try {
    const { wasm } = await import(
      "@prisma/client/runtime/query_compiler_bg.postgresql.wasm-base64.mjs"
    );
    return wasm;
  } catch (error) {
    throw new Error(
      "Unable to read Prisma's embedded Query Compiler WASM. Run `npm install` " +
        "(and `npx prisma generate`) first — `@prisma/client` must be installed " +
        "in node_modules.",
      { cause: error },
    );
  }
}

async function main() {
  const base64 = await readBase64Wasm();
  if (typeof base64 !== "string" || base64.length === 0) {
    throw new Error("Prisma's embedded Query Compiler WASM module exported no base64 payload.");
  }

  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < WASM_MAGIC.length || !bytes.subarray(0, WASM_MAGIC.length).equals(WASM_MAGIC)) {
    throw new Error(
      `Prisma's embedded Query Compiler WASM does not start with the WebAssembly header ` +
        `(decoded ${bytes.length} bytes). Refusing to write an invalid .wasm file.`,
    );
  }

  const existing = await readFile(outputPath).catch(() => null);
  if (existing && existing.equals(bytes)) {
    console.log(
      `${relative(repoRoot, outputPath)} is up to date (${bytes.length} bytes, Prisma Query Compiler).`,
    );
    return;
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, bytes);
  console.log(
    `Wrote ${relative(repoRoot, outputPath)} (${bytes.length} bytes, Prisma Query Compiler ` +
      `for the Cloudflare Worker entry).`,
  );
}

await main();
