import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center gap-6 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 shadow-[0_0_20px_rgba(34,211,238,0.15)]">
        <span className="text-xl font-bold">RA</span>
      </div>
      <h1 className="text-3xl font-semibold tracking-tight text-white">
        Risk-Aware AI Development
      </h1>
      <p className="max-w-xl text-sm text-slate-400">
        &ldquo;Let AI Build. Let Risk Decide.&rdquo; Phase 0 scaffold. The
        production MVP will execute real requirement decomposition, deterministic
        + LLM risk scoring, sandboxed code synthesis, automated tests, Git PR
        generation, and RBAC human-in-the-loop approval gates.
      </p>
      <Link
        href="/demo"
        className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400"
      >
        View the prototype demo &rarr;
      </Link>
      <p className="font-mono text-[11px] text-slate-600">
        Spec files: 00_MASTER_BUILD_PROMPT.md, 01–06_*.md (repo root)
      </p>
    </main>
  );
}
