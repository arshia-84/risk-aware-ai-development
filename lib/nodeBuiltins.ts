// Workers-safe access to Node builtins (`node:fs`, `node:fs/promises`, `node:path`).
//
// Why this module exists: the local file fallbacks (JSON audit ledger,
// analyzed-task registry, local project repository) are imported by the
// Workers routes, so a *static* `import ... from "node:fs"` would end up in
// the OpenNext/Workers bundle — and that build fails outright with
// `UnhandledSchemeError: Reading from "node:fs" is not handled by plugins`
// (webpack has no handler for the `node:` scheme in an Edge-style build, and
// Workers has no filesystem for the module to talk to anyway, even with the
// `nodejs_compat` compatibility flag enabled). The flag provides the APIs
// at *runtime*; it cannot make a bundler resolve them or conjure a disk.
//
// Instead, the builtins are loaded lazily at call time through
// `process.getBuiltinModule(id)` (Node >= 22.3; DEPLOYMENT.md pins
// `NODE_VERSION=22`). Webpack does not trace a plain member-function call, so
// nothing Node-only enters the Workers bundle, while on Node/Docker the exact
// same builtin implementations back the file fallbacks as before.
//
// Failure semantics when a builtin is unavailable (Cloudflare Workers):
//   * The sync `node*Sync` wrappers throw. Every existing call site already
//     wraps its file access in try/catch and falls back to the in-memory
//     store (projects repository, analyzed-task registry), so behavior there
//     is unchanged.
//   * `getAsyncFs()` returns `null`; `FileAuditLedgerStore` treats that as
//     "no filesystem here" and degrades to its in-memory store instead of
//     failing every read/write.
//   * The path helpers never throw: they delegate to the real `node:path`
//     when present and to a small POSIX fallback otherwise. In Workers the
//     resulting strings are only used to derive fallback file names that the
//     (unavailable) fs layer then refuses to touch.

export interface SyncFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, options: { recursive: true }): void;
  readFileSync(path: string, encoding: "utf8"): string;
  writeFileSync(path: string, data: string, encoding: "utf8"): void;
  renameSync(oldPath: string, newPath: string): void;
}

export interface AsyncFs {
  mkdir(path: string, options: { recursive: true }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface BuiltinPath {
  join(...parts: string[]): string;
  dirname(path: string): string;
  resolve(...parts: string[]): string;
  relative(from: string, to: string): string;
}

type ProcessWithBuiltinModule = {
  getBuiltinModule?: (id: string) => unknown;
};

/**
 * Loads any Node builtin by id (`"node:fs"`, `"node:module"`, …) without a
 * static import, or returns `null` when this runtime has no Node module
 * loader (Cloudflare Workers). Exported for the one other Node-only consumer:
 * `ioredis`, loaded via `node:module`'s `createRequire` in
 * `lib/security/rateLimit.ts`.
 */
export function loadNodeBuiltin(id: string): unknown {
  return loadBuiltin(id);
}

function loadBuiltin(id: string): unknown {
  try {
    const proc = (globalThis as { process?: ProcessWithBuiltinModule }).process;
    if (!proc || typeof proc.getBuiltinModule !== "function") return null;
    return proc.getBuiltinModule(id) ?? null;
  } catch {
    return null;
  }
}

let cachedSyncFs: SyncFs | null | undefined;
let cachedAsyncFs: AsyncFs | null | undefined;
let cachedBuiltinPath: BuiltinPath | null | undefined;

function hasFunctions(value: unknown, names: readonly string[]): boolean {
  if (!value || typeof value !== "object") return false;
  return names.every((name) => typeof (value as Record<string, unknown>)[name] === "function");
}

/** The synchronous `node:fs` surface used by the local fallbacks, or `null` off-Node. */
export function getSyncFs(): SyncFs | null {
  if (cachedSyncFs === undefined) {
    const mod = loadBuiltin("node:fs");
    cachedSyncFs = hasFunctions(mod, ["existsSync", "mkdirSync", "readFileSync", "renameSync", "writeFileSync"])
      ? (mod as SyncFs)
      : null;
  }
  return cachedSyncFs;
}

/** The `node:fs/promises` surface used by the file audit ledger, or `null` off-Node. */
export function getAsyncFs(): AsyncFs | null {
  if (cachedAsyncFs === undefined) {
    const mod = loadBuiltin("node:fs/promises");
    cachedAsyncFs = hasFunctions(mod, ["mkdir", "readFile", "rename", "unlink", "writeFile"])
      ? (mod as AsyncFs)
      : null;
  }
  return cachedAsyncFs;
}

function getBuiltinPath(): BuiltinPath | null {
  if (cachedBuiltinPath === undefined) {
    const mod = loadBuiltin("node:path");
    cachedBuiltinPath = hasFunctions(mod, ["dirname", "join", "relative", "resolve"]) ? (mod as BuiltinPath) : null;
  }
  return cachedBuiltinPath;
}

function requireSyncFs(): SyncFs {
  const fs = getSyncFs();
  if (!fs) {
    throw new Error('Node builtin "node:fs" is unavailable in this runtime (Workers); local file fallback disabled.');
  }
  return fs;
}

function requireAsyncFs(): AsyncFs {
  const fs = getAsyncFs();
  if (!fs) {
    throw new Error(
      'Node builtin "node:fs/promises" is unavailable in this runtime (Workers); local file fallback disabled.',
    );
  }
  return fs;
}

export function nodeExistsSync(path: string): boolean {
  return requireSyncFs().existsSync(path);
}

export function nodeMkdirSync(path: string): void {
  requireSyncFs().mkdirSync(path, { recursive: true });
}

export function nodeReadFileSync(path: string): string {
  return requireSyncFs().readFileSync(path, "utf8");
}

export function nodeWriteFileSync(path: string, data: string): void {
  requireSyncFs().writeFileSync(path, data, "utf8");
}

export function nodeRenameSync(oldPath: string, newPath: string): void {
  requireSyncFs().renameSync(oldPath, newPath);
}

export function nodeMkdir(path: string): Promise<void> {
  return requireAsyncFs().mkdir(path, { recursive: true });
}

export function nodeReadFile(path: string): Promise<string> {
  return requireAsyncFs().readFile(path, "utf8");
}

export function nodeWriteFile(path: string, data: string): Promise<void> {
  return requireAsyncFs().writeFile(path, data, "utf8");
}

export function nodeRename(oldPath: string, newPath: string): Promise<void> {
  return requireAsyncFs().rename(oldPath, newPath);
}

export function nodeUnlink(path: string): Promise<void> {
  return requireAsyncFs().unlink(path);
}

/** `process.cwd()` that never throws (some runtimes throw or lack it). */
export function safeCwd(): string {
  try {
    const proc = (globalThis as { process?: { cwd?: () => string } }).process;
    return typeof proc?.cwd === "function" ? proc.cwd() : "/";
  } catch {
    return "/";
  }
}

/** `process.pid` that never throws (used only for temp-file names). */
export function safePid(): number {
  try {
    const proc = (globalThis as { process?: { pid?: unknown } }).process;
    return typeof proc?.pid === "number" ? proc.pid : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// POSIX path fallbacks (only used when `node:path` is unavailable, i.e. in Workers)
// ---------------------------------------------------------------------------

function normalizePosix(path: string): string {
  const isAbsolute = path.startsWith("/");
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!isAbsolute) out.push("..");
      continue;
    }
    out.push(segment);
  }
  const joined = out.join("/");
  if (isAbsolute) return `/${joined}`;
  return joined === "" ? "." : joined;
}

function joinPosix(...parts: string[]): string {
  const nonEmpty = parts.filter((part) => part !== "");
  if (nonEmpty.length === 0) return ".";
  return normalizePosix(nonEmpty.join("/"));
}

function dirnamePosix(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "") return path.startsWith("/") ? "/" : ".";
  const index = trimmed.lastIndexOf("/");
  if (index === -1) return ".";
  if (index === 0) return "/";
  return normalizePosix(trimmed.slice(0, index));
}

function resolvePosix(...parts: string[]): string {
  let resolved = safeCwd();
  for (const part of parts) {
    if (part === "") continue;
    resolved = part.startsWith("/") ? normalizePosix(part) : joinPosix(resolved, part);
  }
  return resolved;
}

function relativePosix(from: string, to: string): string {
  const fromParts = normalizePosix(from).split("/").filter(Boolean);
  const toParts = normalizePosix(to).split("/").filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common += 1;
  }
  const parts = [...Array.from({ length: fromParts.length - common }, () => ".."), ...toParts.slice(common)];
  return parts.join("/");
}

export function joinPath(...parts: string[]): string {
  return getBuiltinPath()?.join(...parts) ?? joinPosix(...parts);
}

export function dirnamePath(path: string): string {
  return getBuiltinPath()?.dirname(path) ?? dirnamePosix(path);
}

export function resolvePath(...parts: string[]): string {
  return getBuiltinPath()?.resolve(...parts) ?? resolvePosix(...parts);
}

export function relativePath(from: string, to: string): string {
  return getBuiltinPath()?.relative(from, to) ?? relativePosix(from, to);
}
