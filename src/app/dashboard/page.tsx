// /dashboard (Phase 7): the signed-in user's analyzed projects.
// Middleware redirects anonymous requests to /login; this server-side check
// is defence in depth. Listing is owner-scoped in the project repository.
import Link from "next/link";
import { redirect } from "next/navigation";
import { FolderKanban, Plus } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { serializeProject } from "@lib/governance/projects";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { DeleteProjectButton } from "@/components/dashboard/DeleteProjectButton";
import { RiskBadge, StatusPill } from "@/components/dashboard/RiskBadge";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

export const metadata = { title: "Dashboard · Risk-Aware AI Development" };

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || iso.startsWith("1970")) return "—";
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard");
  const user = session.user;

  const runtime = await getGovernanceRuntime();
  const repository = resolveProjectRepository(runtime);
  const records = await repository
    .listForUser({ id: user.id, email: user.email ?? "" })
    .catch(() => []);
  const projects = await Promise.all(
    records.map(async (record) => {
      const entries = await runtime.ledger.listByProject(record.id).catch(() => []);
      return serializeProject(record, entries);
    }),
  );

  return (
    <main className="relative mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Your projects</h1>
          <p className="mt-1 text-sm text-slate-400">
            Analyzed projects owned by <span className="font-mono text-slate-200">{user.email}</span> ({user.role}).
            Every analysis is persisted here and survives restarts.
          </p>
        </div>
        <Link
          href="/dashboard/new"
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-cyan-400"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New analysis
        </Link>
      </header>

      {projects.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-700 bg-[#0b111c] p-8 text-center">
          <FolderKanban className="mx-auto h-8 w-8 text-cyan-300" aria-hidden />
          <h2 className="mt-3 text-sm font-semibold text-white">No analyzed projects yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            Run your first risk analysis: the result is saved as a project with per-task risk tiers, approval
            actions, and handoff prompts.
          </p>
          <Link
            href="/dashboard/new"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400"
          >
            <Plus className="h-4 w-4" aria-hidden />
            New analysis
          </Link>
        </section>
      ) : (
        <section aria-label="Projects" className="overflow-hidden rounded-xl border border-slate-800 bg-[#0b111c]">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                <th scope="col" className="px-4 py-3 font-medium">Project</th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">Tasks</th>
                <th scope="col" className="hidden px-4 py-3 font-medium md:table-cell">Highest risk</th>
                <th scope="col" className="hidden px-4 py-3 font-medium lg:table-cell">Last analyzed</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.id} className="border-b border-slate-800/70 last:border-0 hover:bg-slate-900/40">
                  <td className="px-4 py-3">
                    <Link
                      href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                      className="font-medium text-slate-100 hover:text-cyan-300"
                    >
                      {project.name}
                    </Link>
                    {project.description && (
                      <span className="mt-0.5 line-clamp-1 block max-w-md text-xs text-slate-500">
                        {project.description}
                      </span>
                    )}
                  </td>
                  <td className="hidden px-4 py-3 text-slate-300 sm:table-cell">{project.taskCount}</td>
                  <td className="hidden px-4 py-3 md:table-cell">
                    {project.highestRiskLevel ? (
                      <RiskBadge level={project.highestRiskLevel} score={project.highestRiskScore} />
                    ) : (
                      <span className="text-xs text-slate-500">—</span>
                    )}
                  </td>
                  <td className="hidden px-4 py-3 text-xs text-slate-400 lg:table-cell">
                    {formatDateTime(project.lastAnalyzedAt)}
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={project.status} />
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap items-center justify-end gap-2">
                      <Link
                        href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
                      >
                        Open project
                      </Link>
                      <DeleteProjectButton projectId={project.id} projectName={project.name} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <p className="text-xs text-slate-500">
        Open the{" "}
        <Link href="/demo" className="text-cyan-300 underline-offset-2 hover:underline">
          live workspace
        </Link>{" "}
        for the full autonomous-development flow, or create a tracked project above.
      </p>
    </main>
  );
}
