// /dashboard (Phase 7 + P1): the signed-in user's persisted projects.
// Middleware redirects anonymous requests to /login; this server-side check
// is defence in depth. Listing is owner-scoped in the project repository.
//
// Phase P1: every row shows name, analysis status (PENDING | ANALYZED |
// FAILED), the analyzed date, task count and highest risk tier, plus the
// actions Open, Delete and — only while PENDING/FAILED — Analyze. Rendering
// this page never starts an analysis: it is a pure read of the database.
import Link from "next/link";
import { redirect } from "next/navigation";
import { FolderKanban, Plus } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { serializeProject } from "@lib/governance/projects";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { AnalyzeProjectButton } from "@/components/dashboard/AnalyzeProjectButton";
import { DeleteProjectButton } from "@/components/dashboard/DeleteProjectButton";
import { AnalysisStatusPill, RiskBadge, StatusPill } from "@/components/dashboard/RiskBadge";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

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
  const isAdmin = user.role === "admin";

  return (
    <main className="relative mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Your projects</h1>
          <p className="mt-1 text-sm text-slate-400">
            Projects owned by <span className="font-mono text-slate-200">{user.email}</span> ({user.role}). Every
            analysis is persisted here and survives restarts — nothing is re-analyzed on refresh.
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
          <h2 className="mt-3 text-sm font-semibold text-white">No projects yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            Start your first analysis: the result is saved as a project with per-task risk tiers, approval actions,
            and cached handoff prompts.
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
                <th scope="col" className="hidden px-4 py-3 font-medium lg:table-cell">Analyzed</th>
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
                    {project.analyzedAt ? formatDateTime(project.analyzedAt) : <span className="text-slate-500">—</span>}
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <AnalysisStatusPill status={project.analysisStatus} />
                      <StatusPill status={project.status} />
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap items-center justify-end gap-2">
                      <Link
                        href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
                      >
                        Open
                      </Link>
                      <AnalyzeProjectButton
                        projectId={project.id}
                        projectName={project.name}
                        prompt={project.description}
                        analysisStatus={project.analysisStatus}
                        analyzedAt={project.analyzedAt}
                        isAdmin={isAdmin}
                      />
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
        Analysis runs once per project, on an explicit click — refreshing this page only re-reads the database.{" "}
        <Link href="/dashboard/new" className="text-cyan-300 underline-offset-2 hover:underline">
          Start a new analysis
        </Link>{" "}
        to create another project.
      </p>
    </main>
  );
}
