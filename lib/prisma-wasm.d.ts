// Ambient types for the two `@prisma/client` runtime modules lib/prisma.ts
// loads directly (Prisma ships them without declarations). Pinned together
// with `@prisma/client` itself (6.19.3 in package.json).
declare module "@prisma/client/runtime/query_compiler_bg.postgresql.wasm-base64.mjs" {
  /** The PostgreSQL Query Compiler WASM module, base64-encoded. */
  export const wasm: string;
}

declare module "@prisma/client/runtime/query_compiler_bg.postgresql.js" {
  /** WASM-bindgen glue module for the PostgreSQL Query Compiler. */
  const glue: unknown;
  export default glue;
}
