// /dashboard (Phase 6): protected. Middleware redirects anonymous requests to
// /login; this server-side check is defence in depth.
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";

export const metadata = { title: "Dashboard · Risk-Aware AI Development" };

const ROLE_SUMMARY: Record<string, string> = {
  developer:
    "You can analyze projects and run autonomous development. Approving gated HIGH-risk tasks and exporting the audit ledger are restricted to security reviewers and admins (the server returns 403).",
  security_reviewer:
    "You can approve or reject gated HIGH-risk tasks and export the approval audit ledger.",
  admin: "You can approve or reject gated HIGH-risk tasks, export the audit ledger, and administer the workspace.",
};

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard");
  const user = session.user;

  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Dashboard</h1>
        <p className="mt-1 text-sm text-slate-400">
          Signed in as <span className="font-mono text-slate-200">{user.email}</span>.
        </p>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        <article className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Account</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Name</dt>
              <dd className="text-slate-200">{user.name ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Email</dt>
              <dd className="font-mono text-slate-200">{user.email}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Role</dt>
              <dd>
                <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-xs text-rose-200">
                  {user.role}
                </span>
              </dd>
            </div>
          </dl>
        </article>

        <article className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-rose-300">What your role can do</h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-300">{ROLE_SUMMARY[user.role] ?? ROLE_SUMMARY.developer}</p>
        </article>
      </section>

      <section className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
        <h2 className="text-sm font-semibold text-white">Next steps</h2>
        <p className="mt-1 text-sm text-slate-400">Open the risk-aware workspace to analyze a project and run the human approval gate.</p>
        <Link
          href="/demo"
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-cyan-400"
        >
          Open the risk workspace
        </Link>
      </section>
    </main>
  );
}
