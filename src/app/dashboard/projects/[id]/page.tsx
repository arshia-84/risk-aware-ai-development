// /dashboard/projects/[id] (Phase 7 + P1): project detail.
// Saved tasks with risk tiers, approval state + gate actions, the audit chain
// summary, and the governance-signed Handoff Prompt per task (Copy +
// Download .md; LOW/MEDIUM immediately, HIGH after approval). There is
// deliberately no code preview/viewer here — the handoff prompt is the
// only artifact this page produces.
//
// Phase P1: the page shows the analysis lifecycle (status + "Analyzed on
// <date>") and only offers Analyze while the project is PENDING/FAILED. Handoff
// prompts already persisted on a task are rendered straight from the record
// (no request, no AI); a prompt is generated at most once per task.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { FileCheck2, Link2, ShieldAlert } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { canApproveTasks } from "@lib/auth/rbac";
import { buildAuditReport } from "@lib/governance/auditReport";
import { matchesOwner, serializeProject, type ProjectTaskView } from "@lib/governance/projects";
import {
  findDesignatedReviewer,
  latestRequestForProject,
} from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveProjectRepository, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { AnalyzeProjectButton } from "@/components/dashboard/AnalyzeProjectButton";
import { DeleteProjectButton } from "@/components/dashboard/DeleteProjectButton";
import { ProjectApprovalControls } from "@/components/dashboard/ProjectApprovalControls";
import { ReviewerRequestSection } from "@/components/dashboard/ReviewerRequestSection";
import { ProjectAuditDrawer } from "@/components/dashboard/ProjectAuditDrawer";
import { AnalysisStatusPill, RiskBadge, StatusPill } from "@/components/dashboard/RiskBadge";
import { HandoffPromptSection } from "@/components/handoff/HandoffPromptSection";
import type { RiskLevel } from "@lib/risk/types";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const metadata = { title: "Project · Risk-Aware AI Development" };

const RISK_RANK: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || iso.startsWith("1970")) return "—";
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

function truncateHash(hash: string | null | undefined): string {
  if (!hash) return "none";
  return hash.length <= 18 ? hash : `${hash.slice(0, 12)}…${hash.slice(-4)}`;
}

const DIMENSION_LABELS: Array<[string, string]> = [
  ["dataSensitivity", "Data sensitivity"],
  ["authAuthzImpact", "Auth/AuthZ impact"],
  ["financialBillingExposure", "Financial/Billing"],
  ["infraSchemaMutation", "Infra/Schema"],
  ["externalApiBlastRadius", "External API"],
];

function TaskCard({
  task,
  canDecide,
  actorEmail,
  actorRole,
}: {
  task: ProjectTaskView;
  canDecide: boolean;
  actorEmail: string;
  actorRole: ProjectApprovalControlsRole;
}) {
  return (
    <article className="space-y-4 rounded-xl border border-slate-800 bg-[#0b111c] p-5" data-testid="project-task">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">{task.title}</h3>
          <p className="mt-0.5 font-mono text-[11px] text-slate-500">
            {task.id}
            {task.category ? ` · ${task.category}` : task.domain ? ` · ${task.domain}` : ""}
            {task.affectedLayers && task.affectedLayers.length > 0 ? ` · ${task.affectedLayers.join(", ")}` : ""}
          </p>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          <RiskBadge level={task.riskLevel} score={task.riskScore} />
          <StatusPill status={task.displayStatus} />
        </span>
      </header>

      {task.whyRisky && (
        <p className="text-sm leading-relaxed text-slate-300">
          <span className="font-medium text-slate-100">Why it is risky: </span>
          {task.whyRisky}
        </p>
      )}
      {task.whatCouldGoWrong && (
        <p className="text-sm leading-relaxed text-slate-400">
          <span className="font-medium text-rose-200">What could go wrong: </span>
          {task.whatCouldGoWrong}
        </p>
      )}

      {task.riskDimensions && (
        <dl className="grid gap-2 sm:grid-cols-5">
          {DIMENSION_LABELS.map(([key, label]) => {
            const value = (task.riskDimensions as Record<string, number> | undefined)?.[key] ?? 0;
            return (
              <div key={key} className="rounded-lg border border-slate-800 bg-slate-900/40 px-2.5 py-2">
                <dt className="text-[10px] uppercase tracking-wide text-slate-500">{label}</dt>
                <dd className="mt-0.5 text-sm font-semibold text-slate-100">
                  {value}
                  <span className="text-[10px] font-normal text-slate-500">/100</span>
                </dd>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={value >= 70 ? "h-full bg-rose-400" : value >= 40 ? "h-full bg-amber-400" : "h-full bg-cyan-400"}
                    style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
                  />
                </div>
              </div>
            );
          })}
        </dl>
      )}

      {task.recommendedMitigations.length > 0 && (
        <div>
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">Required controls</h4>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-slate-300">
            {task.recommendedMitigations.map((mitigation) => (
              <li key={mitigation}>{mitigation}</li>
            ))}
          </ul>
        </div>
      )}

      {(task.riskLevel === "MEDIUM" || task.riskLevel === "HIGH") && (
        <ProjectApprovalControls
          taskId={task.id}
          riskLevel={task.riskLevel}
          recommendedMitigations={task.recommendedMitigations}
          canDecide={canDecide}
          actorEmail={actorEmail}
          actorRole={actorRole}
          {...(task.latestDecision ? { latestDecision: task.latestDecision } : {})}
        />
      )}

      <HandoffPromptSection
        taskId={task.id}
        riskLevel={task.riskLevel}
        approvedByHuman={task.approvedByHuman}
        initialPrompt={task.handoffPrompt ?? null}
        generatedAt={task.handoffGeneratedAt ?? null}
      />
    </article>
  );
}

type ProjectApprovalControlsRole = React.ComponentProps<typeof ProjectApprovalControls>["actorRole"];

export default async function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(`/dashboard/projects/${id}`)}`);
  }
  const user = session.user;

  const runtime = await getGovernanceRuntime();
  const repository = resolveProjectRepository(runtime);
  const record = await repository.getById(id).catch(() => null);
  if (!record) notFound();

  const isOwner = matchesOwner(record.ownerId, record.ownerEmail, { id: user.id, email: user.email ?? "" });
  const canDecide = canApproveTasks(user.role);
  if (!isOwner && !canDecide) notFound();

  const entries = await runtime.ledger.listByProject(record.id).catch(() => []);
  const allEntries = await runtime.ledger.list().catch(() => entries);
  const report = buildAuditReport({
    projectId: record.id,
    entries,
    allEntries,
    store: runtime.ledger.info,
  });
  const project = serializeProject(record, entries);
  const tasks = [...project.tasks].sort(
    (a, b) => RISK_RANK[b.riskLevel] - RISK_RANK[a.riskLevel] || b.riskScore - a.riskScore,
  );
  const canExportAudit = canDecide || isOwner;

  // Phase P2: reviewer-request state for this project. When an ACCEPTED
  // request exists, only the designated reviewer (or an admin) may decide
  // HIGH-risk tasks — MEDIUM tasks keep the plain role gate.
  const reviewerRepository = resolveReviewerRequestRepository(runtime);
  const latestReviewRequest = await latestRequestForProject(reviewerRepository, record.id).catch(() => null);
  const designatedReviewer = await findDesignatedReviewer(reviewerRepository, record.id).catch(() => null);
  const currentUsername = user.username ?? null;
  const isDesignatedReviewer =
    Boolean(designatedReviewer) &&
    (designatedReviewer!.reviewerId === user.id ||
      (Boolean(currentUsername) &&
        designatedReviewer!.reviewerUsername.trim().toLowerCase() === currentUsername!.trim().toLowerCase()) ||
      (Boolean(designatedReviewer!.reviewerEmail) &&
        designatedReviewer!.reviewerEmail!.trim().toLowerCase() === (user.email ?? "").trim().toLowerCase()));
  function canDecideForRisk(riskLevel: RiskLevel): boolean {
    if (!canDecide) return false;
    if (riskLevel !== "HIGH" || !designatedReviewer) return true;
    return user.role === "admin" || isDesignatedReviewer;
  }

  return (
    <main className="relative mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <p className="text-[11px] uppercase tracking-wider text-cyan-300">
            <Link href="/dashboard" className="hover:underline">
              Dashboard
            </Link>{" "}
            / Project
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">{project.name}</h1>
          {project.description && <p className="mt-1 text-sm leading-relaxed text-slate-400">{project.description}</p>}
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
            <span>
              Tasks <span className="font-semibold text-slate-200">{project.taskCount}</span>
            </span>
            <span>
              Highest risk{" "}
              {project.highestRiskLevel ? (
                <span className="font-semibold text-slate-200">
                  {project.highestRiskLevel} ({project.highestRiskScore}/100)
                </span>
              ) : (
                "—"
              )}
            </span>
            <span>
              Analysis <AnalysisStatusPill status={project.analysisStatus} />
            </span>
            <span>
              {project.analyzedAt ? "Analyzed on" : "Last activity"}{" "}
              <span className="font-semibold text-slate-200">
                {formatDateTime(project.analyzedAt ?? project.lastAnalyzedAt)}
              </span>
            </span>
            <span>
              Created <span className="font-semibold text-slate-200">{formatDateTime(project.createdAt)}</span>
            </span>
          </dl>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          <StatusPill status={project.status} />
          <AnalyzeProjectButton
            projectId={project.id}
            projectName={project.name}
            prompt={project.description}
            analysisStatus={project.analysisStatus}
            analyzedAt={project.analyzedAt}
            isAdmin={user.role === "admin"}
          />
          <Link
            href="/dashboard/new"
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-cyan-500/40 hover:text-cyan-200"
          >
            New analysis
          </Link>
          {isOwner && <DeleteProjectButton projectId={project.id} projectName={project.name} redirectTo="/dashboard" />}
        </span>
      </header>

      <section aria-label="Tasks" className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldAlert className="h-4 w-4 text-rose-300" aria-hidden />
          Tasks ({tasks.length})
        </h2>
        {tasks.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-700 bg-[#0b111c] p-6 text-sm text-slate-400">
            This project has no tasks yet. Use the Analyze action above to run its analysis once.
          </p>
        ) : (
          tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              canDecide={canDecideForRisk(task.riskLevel)}
              actorEmail={user.email ?? ""}
              actorRole={user.role}
            />
          ))
        )}
      </section>

      <ReviewerRequestSection
        projectId={project.id}
        latestRequest={
          latestReviewRequest
            ? {
                id: latestReviewRequest.id,
                projectId: latestReviewRequest.projectId,
                projectName: latestReviewRequest.projectName,
                requesterId: latestReviewRequest.requesterId,
                requesterUsername: latestReviewRequest.requesterUsername,
                reviewerId: latestReviewRequest.reviewerId,
                reviewerUsername: latestReviewRequest.reviewerUsername,
                message: latestReviewRequest.message,
                status: latestReviewRequest.status,
                createdAt: latestReviewRequest.createdAt,
                respondedAt: latestReviewRequest.respondedAt,
              }
            : null
        }
        canSelfReview={user.role === "security_reviewer" || user.role === "admin"}
        currentUsername={currentUsername}
        isRequester={isOwner}
      />

      <section aria-label="Audit chain" className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <FileCheck2 className="h-4 w-4 text-cyan-300" aria-hidden />
            Audit chain summary
          </h2>
          <span
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
              report.chain.verified
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/30 bg-rose-500/10 text-rose-300"
            }`}
          >
            {report.chain.verified ? "Chain verified" : "Chain BROKEN"}
          </span>
        </div>
        <dl className="mt-3 grid gap-2 text-xs text-slate-400 sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Decisions in this project</dt>
            <dd className="mt-0.5 text-sm font-semibold text-slate-100">{report.entries.length}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Entries checked</dt>
            <dd className="mt-0.5 text-sm font-semibold text-slate-100">{report.chain.checked}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Store</dt>
            <dd className="mt-0.5 font-mono text-[11px] text-slate-200">{report.store.kind}</dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-slate-500">
              <Link2 className="h-3 w-3" aria-hidden /> Head hash
            </dt>
            <dd className="mt-0.5 font-mono text-[11px] text-slate-200">{truncateHash(report.chain.headHash)}</dd>
          </div>
        </dl>

        {report.chain.break && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            Chain break at entry {report.chain.break.index} ({report.chain.break.reason}): {report.chain.break.detail}
          </p>
        )}

        {report.entries.length > 0 ? (
          <ul className="mt-4 space-y-2">
            {[...report.entries].reverse().slice(0, 10).map((entry) => (
              <li key={entry.id} className="rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-xs">
                <span className="font-semibold text-slate-100">{entry.riskSnapshot.taskTitle}</span>{" "}
                <span className={entry.decision === "APPROVED" ? "text-emerald-300" : "text-rose-300"}>
                  {entry.decision}
                </span>{" "}
                <span className="text-slate-400">
                  by {entry.actorEmail} ({entry.role}) · {formatDateTime(entry.createdAt)}
                </span>
                <span className="mt-0.5 block text-slate-400">{entry.rationale}</span>
                <span className="mt-0.5 block font-mono text-[10px] text-slate-500">
                  sha256 {truncateHash(entry.entryHash)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-slate-500">No approval decisions recorded for this project yet.</p>
        )}

        <p className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <ProjectAuditDrawer
            canExport={canExportAudit}
            initialReport={{
              ok: true,
              projectId: report.projectId,
              generatedAt: report.generatedAt,
              store: report.store,
              chain: report.chain,
              entries: report.entries,
            }}
          />
        </p>

        {canExportAudit && (
          <p className="mt-2 flex flex-wrap gap-2 text-xs">
            <a
              href={`/api/projects/${encodeURIComponent(project.id)}/audit?format=csv`}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
            >
              Export audit CSV
            </a>
            <a
              href={`/api/projects/${encodeURIComponent(project.id)}/audit?format=json`}
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-500/20"
            >
              Export audit JSON
            </a>
          </p>
        )}
      </section>
    </main>
  );
}
