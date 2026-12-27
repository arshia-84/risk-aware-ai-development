import { readFile, stat } from "node:fs/promises";

const bundlePath = ".open-next/server-functions/default/handler.mjs";
const workerEntryPath = "cloudflare/worker.ts";
const workerEntryBundlePath = ".open-next/worker.js";
const queryCompilerWasmPath = "cloudflare/query_compiler_bg.postgresql.wasm";

async function readRequiredFile(path, description) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Unable to read ${description} at ${path}`, { cause: error });
  }
}

async function readRequiredBytes(path, description) {
  try {
    return await readFile(path);
  } catch (error) {
    throw new Error(`Unable to read ${description} at ${path}`, { cause: error });
  }
}

// --- The generated Worker bundle (Next.js server) ---------------------------

const bundle = await readRequiredFile(bundlePath, "the OpenNext Worker bundle");

// These identifiers are emitted by Prisma's generated Node client entry when
// it includes the filesystem-based query-compiler loader. Keep this narrowly
// scoped: other application dependencies may legitimately use fs APIs.
const nodeClientLoaderMarkers = ["queryCompilerWasmFilePath", "queryCompilerWasmFileBytes"];
const foundNodeLoaderMarkers = nodeClientLoaderMarkers.filter((marker) => bundle.includes(marker));
if (foundNodeLoaderMarkers.length > 0) {
  throw new Error(
    `The Worker bundle contains Prisma's Node filesystem Query Compiler loader: ${foundNodeLoaderMarkers.join(", ")}`,
  );
}

if (!bundle.includes("wasm-compiler-edge")) {
  throw new Error("The Worker bundle does not contain Prisma's generated WASM client runtime.");
}
if (!bundle.includes("configOverride")) {
  throw new Error("The Worker bundle is missing the Prisma in-memory compiler loader override.");
}

// --- The custom Worker entry (pre-compiled Query Compiler WASM) -------------

// `wrangler.jsonc` must point at the custom entry: the Query Compiler module
// can only be pre-compiled by wrangler from a static `.wasm` import, and
// application code is bundled by webpack/OpenNext instead. workerd rejects
// `new WebAssembly.Module(bytes)` at request time with "Wasm code generation
// disallowed by embedder" — the failure this entry exists to prevent.
await readRequiredFile(workerEntryBundlePath, "the generated OpenNext Worker entry");

const workerEntry = await readRequiredFile(workerEntryPath, "the Cloudflare Worker entry");
const entryRequirements = [
  ['./query_compiler_bg.postgresql.wasm', "static import of the Query Compiler .wasm file"],
  ["globalThis.__PRISMA_QUERY_COMPILER_WASM__", "publication of the compiled module on globalThis"],
  [".open-next/worker.js", "re-export of the generated OpenNext handler"],
];
for (const [needle, description] of entryRequirements) {
  if (!workerEntry.includes(needle)) {
    throw new Error(`The Cloudflare Worker entry (${workerEntryPath}) is missing the ${description}.`);
  }
}

// A missing/empty/corrupt artifact would only surface as a wrangler bundling
// error at deploy time (or, without the entry, as a runtime CompileError).
const wasmStats = await stat(queryCompilerWasmPath).catch(() => null);
if (!wasmStats?.isFile() || wasmStats.size === 0) {
  throw new Error(
    `The Query Compiler WASM is missing at ${queryCompilerWasmPath} — run \`npm run prisma:wasm\` ` +
      `(part of \`npm run build:worker\`) before building the Worker.`,
  );
}
const wasmBytes = await readRequiredBytes(queryCompilerWasmPath, "the Query Compiler WASM");
const wasmHeader = wasmBytes.subarray(0, 8);
const expectedHeader = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
if (!wasmHeader.equals(expectedHeader)) {
  throw new Error(
    `${queryCompilerWasmPath} is not a valid WebAssembly module (bad magic bytes) — ` +
      `regenerate it with \`npm run prisma:wasm\`.`,
  );
}

console.log(
  "Prisma Worker bundle check passed (WASM runtime present; Node fs loader absent; " +
    `pre-compiled Query Compiler WASM ${(wasmStats.size / 1024 / 1024).toFixed(2)} MiB imported by ${workerEntryPath}).`,
);
