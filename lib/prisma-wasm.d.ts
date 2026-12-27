// Ambient types for the two `@prisma/client` runtime modules lib/prisma.ts
// loads directly (Prisma ships them without declarations), plus the contract
// between the Cloudflare Worker entry and the Prisma factory.
// Pinned together with `@prisma/client` itself (6.19.3 in package.json).
declare module "@prisma/client/runtime/query_compiler_bg.postgresql.wasm-base64.mjs" {
  /** The PostgreSQL Query Compiler WASM module, base64-encoded. */
  export const wasm: string;
}

declare module "@prisma/client/runtime/query_compiler_bg.postgresql.js" {
  /** WASM-bindgen glue module for the PostgreSQL Query Compiler. */
  const glue: unknown;
  export default glue;
}

/**
 * A static `.wasm` import in the Cloudflare Worker entry
 * (`cloudflare/worker.ts`). wrangler pre-compiles the file at deploy time, so
 * the import evaluates to a ready `WebAssembly.Module` — no code generation at
 * runtime (which workerd forbids; see the worker entry's header).
 */
declare module "*.wasm" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}

/**
 * The Query Compiler module handed from the Cloudflare Worker entry to
 * `lib/prisma.ts`. Set once during Worker startup by `cloudflare/worker.ts`;
 * `undefined` everywhere else (Node compiles Prisma's base64 copy itself).
 */
// `var` (not `let`) on purpose: only `var` declarations surface as properties
// of `globalThis`, which is how cloudflare/worker.ts assigns the module.
// eslint-disable-next-line no-var -- see above
declare var __PRISMA_QUERY_COMPILER_WASM__: WebAssembly.Module | undefined;
