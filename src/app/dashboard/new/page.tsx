// /dashboard/new (Phase P1): start ONE new analysis, explicitly.
//
// The form below only calls POST /api/projects/analyze when the user presses
// "Analyze & save project". Loading or refreshing this page never runs the
// engine — it only reads the user's persisted projects and, when one is still
// an unanalyzed draft (PENDING/FAILED), offers it back so a revisit resumes the
// existing project instead of creating a duplicate.
import Link from "next/link";
import { redirect } from "next/navigation";
import { FolderOpen } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { serializeProject } from "@lib/governance/projects";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { AnalyzeProjectButton } from "@/components/dashboard/AnalyzeProjectButton";
import { AnalysisStatusPill } from "@/components/dashboard/RiskBadge";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const metadata = { title: "New analysis · Risk-Aware AI Development" };

export default async function NewAnalysisPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard%2Fnew");
  const user = session.user;

  // Read-only: the existing projects of this user (no analysis is started here).
  const runtime = await getGovernanceRuntime();
  const repository = resolveProjectRepository(runtime);
  const records = await repository.listForUser({ id: user.id, email: user.email ?? "" }).catch(() => []);
  const projects = records.map((record) => serializeProject(record, []));
  const drafts = projects.filter((project) => project.analysisStatus !== "ANALYZED");
  const analyzed = projects.filter((project) => project.analysisStatus === "ANALYZED");
  const isAdmin = user.role === "admin";

  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-white">New analysis</h1>
        <p className="mt-1 text-sm text-slate-400">
          Describe what you want to build. The risk engine decomposes it into tasks, scores every task, and saves the
          result as a project owned by {user.email}. Nothing is analyzed until you press Analyze.
        </p>
      </header>

      {drafts.length > 0 && (
        <section
          aria-label="Existing drafts"
          className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-950/10 p-5"
          data-testid="draft-projects"
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-100">
            <FolderOpen className="h-4 w-4" aria-hidden />
            You already have {drafts.length} unanalyzed {drafts.length === 1 ? "draft" : "drafts"}
          </h2>
          <p className="text-xs text-slate-400">
            Revisiting this page does not analyze anything. Continue an existing draft below, or start a new project
            with the form.
          </p>
          <ul className="space-y-2">
            {drafts.slice(0, 5).map((project) => (
              <li
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0b111c] px-3 py-2"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                    className="text-sm font-medium text-slate-100 hover:text-cyan-300"
                  >
                    {project.name}
                  </Link>
                  <AnalysisStatusPill status={project.analysisStatus} />
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <AnalyzeProjectButton
                    projectId={project.id}
                    projectName={project.name}
                    prompt={project.description}
                    analysisStatus={project.analysisStatus}
                    analyzedAt={project.analyzedAt}
                    isAdmin={isAdmin}
                  />
                  <Link
                    href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-cyan-500/40 hover:text-cyan-200"
                  >
                    Open
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {analyzed.length > 0 && (
        <section aria-label="Existing projects" className="rounded-xl border border-slate-800 bg-[#0b111c] p-4">
          <h2 className="text-sm font-semibold text-white">Already analyzed</h2>
          <p className="mt-1 text-xs text-slate-400">
            These projects are analyzed once and never re-run automatically. Open one to see its saved tasks,
            approval state and cached handoff prompts.
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {analyzed.slice(0, 5).map((project) => (
              <li key={project.id}>
                <Link
                  href={`/dashboard/projects/${encodeURIComponent(project.id)}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20"
                >
                  {project.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
        <NewAnalysisForm
          canSelfReview={user.role === "security_reviewer" || user.role === "admin"}
          currentUsername={user.username ?? null}
        />
      </section>
    </main>
  );
}
