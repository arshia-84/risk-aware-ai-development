// /dashboard (Phase 7 + P1 + P3): the signed-in user's persisted projects.
// Middleware redirects anonymous requests to /login; this server-side check
// is defence in depth. Listing is owner-scoped in the project repository.
//
// Phase P3 adds header stats (total / analyzed / pending approvals / pending
// inbox requests) and renders projects as cards with a risk-distribution
// chart. Rendering this page never starts an analysis: it only reads.
import Link from "next/link";
import { redirect } from "next/navigation";
import { FolderKanban, Inbox, ListChecks, Lock, Plus, Shapes } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { serializeProject } from "@lib/governance/projects";
import { reviewerInboxCounts } from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveProjectRepository, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { AnalyzeProjectButton } from "@/components/dashboard/AnalyzeProjectButton";
import { DeleteProjectButton } from "@/components/dashboard/DeleteProjectButton";
import { AnalysisStatusPill, StatusPill } from "@/components/dashboard/RiskBadge";
import { RiskDistributionChart } from "@/components/charts/RiskDistributionChart";
import type { RiskLevel } from "@lib/risk/types";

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

function StatCard({
  icon,
  label,
  value,
  hint,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  hint: string;
  testId: string;
}) {
  return (
    <div className="glass-card glass-card-hover p-4" data-testid={testId}>
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
        {icon}
        {label}
      </p>
      <p className="mt-1.5 text-3xl font-bold tracking-tight text-white">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
    </div>
  );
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

  const analyzedCount = projects.filter((p) => p.analysisStatus === "ANALYZED").length;
  const pendingApprovalCount = projects.filter((p) => p.status === "BLOCKED_APPROVAL").length;

  const inboxCounts = await reviewerInboxCounts(resolveReviewerRequestRepository(runtime), {
    id: user.id,
    email: user.email ?? "",
    role: user.role,
    username: user.username ?? null,
    source: "session",
  }).catch(() => null);
  const pendingInboxCount = inboxCounts?.pendingForMe ?? 0;

  return (
    <main className="relative mx-auto max-w-6xl space-y-6 px-4 py-10 sm:px-6">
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
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-sm font-semibold text-slate-950 shadow-glow transition hover:bg-sky-400"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New analysis
        </Link>
      </header>

      <section aria-label="Dashboard summary" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          testId="stat-total-projects"
          icon={<Shapes className="h-3.5 w-3.5" aria-hidden />}
          label="Total projects"
          value={projects.length}
          hint="persisted analyses"
        />
        <StatCard
          testId="stat-analyzed"
          icon={<ListChecks className="h-3.5 w-3.5" aria-hidden />}
          label="Analyzed"
          value={analyzedCount}
          hint={`${projects.length - analyzedCount} draft${projects.length - analyzedCount === 1 ? "" : "s"}`}
        />
        <StatCard
          testId="stat-pending-approvals"
          icon={<Lock className="h-3.5 w-3.5" aria-hidden />}
          label="Pending approvals"
          value={pendingApprovalCount}
          hint="projects blocked at the HIGH gate"
        />
        <StatCard
          testId="stat-pending-inbox"
          icon={<Inbox className="h-3.5 w-3.5" aria-hidden />}
          label="Pending inbox requests"
          value={pendingInboxCount}
          hint={user.username ? `addressed to @${user.username}` : "no username on this account"}
        />
      </section>

      {projects.length === 0 ? (
        <section className="glass-card border-dashed p-8 text-center" data-testid="dashboard-empty-state">
          <FolderKanban className="mx-auto h-8 w-8 text-sky-300" aria-hidden />
          <h2 className="mt-3 text-sm font-semibold text-white">No projects yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            Start your first analysis: the result is saved as a project with per-task risk tiers, approval actions,
            and cached handoff prompts.
          </p>
          <Link
            href="/dashboard/new"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-sm font-semibold text-slate-950 shadow-glow transition hover:bg-sky-400"
          >
            <Plus className="h-4 w-4" aria-hidden />
            New analysis
          </Link>
        </section>
      ) : (
        <section aria-label="Projects" className="grid gap-4 md:grid-cols-2">
          {projects.map((project) => {
            const counts: Partial<Record<RiskLevel, number>> = {};
            for (const task of project.tasks) counts[task.riskLevel] = (counts[task.riskLevel] ?? 0) + 1;
            return (
              <article key={project.id} className="glass-card glass-card-hover flex flex-col p-5" data-testid="project-card">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                      className="text-base font-semibold text-slate-50 transition hover:text-sky-300"
                    >
                      {project.name}
                    </Link>
                    {project.description && (
                      <p className="mt-0.5 line-clamp-2 max-w-md text-xs text-slate-500">{project.description}</p>
                    )}
                  </div>
                  <span className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <AnalysisStatusPill status={project.analysisStatus} />
                    <StatusPill status={project.status} />
                  </span>
                </div>

                <div className="mt-4 flex items-center justify-between gap-3">
                  <RiskDistributionChart counts={counts} title={`Risk distribution for ${project.name}`} size={104} />
                  <dl className="space-y-1.5 text-xs text-slate-400">
                    <div>
                      <dt className="inline text-slate-500">Tasks </dt>
                      <dd className="inline font-semibold text-slate-100">{project.taskCount}</dd>
                    </div>
                    <div>
                      <dt className="inline text-slate-500">Highest risk </dt>
                      <dd className="inline font-semibold text-slate-100">
                        {project.highestRiskLevel ? `${project.highestRiskLevel} (${project.highestRiskScore}/100)` : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline text-slate-500">Analyzed </dt>
                      <dd className="inline font-semibold text-slate-100">
                        {project.analyzedAt ? formatDateTime(project.analyzedAt) : "—"}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/5 pt-4">
                  <Link
                    href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                    className="rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20"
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
                </div>
              </article>
            );
          })}
        </section>
      )}

      <p className="text-xs text-slate-500">
        Analysis runs once per project, on an explicit click — refreshing this page only re-reads the database.{" "}
        <Link href="/dashboard/new" className="text-sky-300 underline-offset-2 hover:underline">
          Start a new analysis
        </Link>{" "}
        to create another project.
      </p>
    </main>
  );
}
