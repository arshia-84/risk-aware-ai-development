import { readFile } from "node:fs/promises";

const bundlePath = ".open-next/server-functions/default/handler.mjs";
let bundle;
try {
  bundle = await readFile(bundlePath, "utf8");
} catch (error) {
  throw new Error(`Unable to read OpenNext Worker bundle at ${bundlePath}`, { cause: error });
}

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

console.log("Prisma Worker bundle check passed (WASM runtime present; Node fs loader absent).");
