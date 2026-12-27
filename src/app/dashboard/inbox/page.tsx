// /dashboard/inbox (Phase P2): review requests addressed to YOU.
//
// Tabs (server-rendered via ?tab=): Pending (actionable — Accept/Reject),
// History (requests addressed to you that you accepted/rejected), and
// Responses (answers to requests YOU sent). Opening the inbox marks your
// notifications read, which clears the account-header badge.

import Link from "next/link";
import { redirect } from "next/navigation";
import { Inbox } from "lucide-react";
import { auth } from "@lib/auth/nextauth";
import { normalizeUsername } from "@lib/auth/validation";
import {
  listRequestsForReviewer,
  resolveActorUsername,
  type ReviewRequestRecord,
} from "@lib/governance/reviewerRequests";
import { getGovernanceRuntime, resolveReviewerRequestRepository } from "@lib/governance/runtime";
import { InboxRequestActions, MarkNotificationsRead } from "@/components/dashboard/InboxRequestActions";

export const metadata = { title: "Inbox · Risk-Aware AI Development" };

export const dynamic = "force-dynamic";

type Tab = "pending" | "history" | "responses";

function parseTab(value: string | string[] | undefined): Tab {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === "history" || raw === "responses" ? raw : "pending";
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

const STATUS_STYLES: Record<ReviewRequestRecord["status"], string> = {
  PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-200",
  ACCEPTED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
  REJECTED: "border-rose-500/30 bg-rose-500/10 text-rose-200",
  CANCELLED: "border-slate-600/40 bg-slate-800/40 text-slate-300",
};

function RequestRow({
  request,
  showActions,
  viewerRole,
}: {
  request: ReviewRequestRecord;
  showActions: boolean;
  viewerRole: "developer" | "security_reviewer" | "admin";
}) {
  const requesterLabel = request.requesterUsername
    ? `@${request.requesterUsername}`
    : (request.requesterEmail ?? request.requesterId);
  return (
    <li className="glass-card glass-card-hover space-y-2 p-4" data-testid="inbox-request">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <p className="text-sm text-slate-200">
            <span className="font-semibold">{requesterLabel}</span> requested your review of{" "}
            {request.projectName ? (
              <Link
                href={`/dashboard/projects/${encodeURIComponent(request.projectId)}`}
                className="font-medium text-sky-300 hover:underline"
              >
                {request.projectName}
              </Link>
            ) : (
              <span className="font-mono text-xs text-slate-400">{request.projectId}</span>
            )}
          </p>
          <p className="text-[11px] text-slate-500">
            {formatDateTime(request.createdAt)}
            {request.respondedAt ? ` · responded ${formatDateTime(request.respondedAt)}` : ""}
          </p>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_STYLES[request.status]}`}
        >
          {request.status}
        </span>
      </div>

      {request.message && (
        <p className="rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-sm text-slate-300">
          {request.message}
        </p>
      )}

      {showActions && (
        <InboxRequestActions
          requestId={request.id}
          reviewerUsername={request.reviewerUsername}
          viewerRole={viewerRole}
        />
      )}
    </li>
  );
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard%2Finbox");
  const user = session.user;

  const tab = parseTab((await searchParams).tab);

  const runtime = await getGovernanceRuntime();
  const repository = resolveReviewerRequestRepository(runtime);
  const actor = {
    id: user.id,
    email: user.email ?? "",
    role: user.role,
    username: user.username ?? null,
    source: "session" as const,
  };
  const username =
    (await resolveActorUsername(actor, { requests: repository }).catch(() => null)) ??
    (user.username ? normalizeUsername(user.username) : null);

  // Phase P4: pending asks match `reviewerUsername` (they carry no reviewerId
  // yet); answered rows match the stamped `reviewerId` so a username change
  // never hides history.
  const pending = await listRequestsForReviewer(repository, actor, ["PENDING"]).catch(() => []);
  const history = await listRequestsForReviewer(repository, actor, ["ACCEPTED", "REJECTED"]).catch(() => []);
  const responses = await repository
    .listRequests({ requesterId: user.id, statuses: ["ACCEPTED", "REJECTED"] })
    .catch(() => []);

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: "pending", label: "Pending", count: pending.length },
    { id: "history", label: "History", count: history.length },
    { id: "responses", label: "Your requests", count: responses.length },
  ];
  const visible = tab === "pending" ? pending : tab === "history" ? history : responses;

  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
      <MarkNotificationsRead />
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-white">
          <Inbox className="h-6 w-6 text-sky-300" aria-hidden />
          Inbox
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          {username ? (
            <>
              Review requests addressed to <span className="font-mono text-slate-200">@{username}</span>. Accepting
              one makes you the designated approver for that project&apos;s HIGH-risk tasks
              {user.role === "developer"
                ? " — as a developer, tick “I agree to act as security reviewer for this project” first."
                : "."}
            </>
          ) : (
            <>Your account has no username yet, so nobody can address a review request to you. Your sent requests and their responses are under “Your requests”.</>
          )}
        </p>
      </header>

      <nav aria-label="Inbox tabs" className="flex flex-wrap gap-2">
        {tabs.map((item) => (
          <Link
            key={item.id}
            href={`/dashboard/inbox?tab=${item.id}`}
            aria-current={tab === item.id ? "page" : undefined}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
              tab === item.id
                ? "bg-sky-500 text-slate-950"
                : "border border-slate-700 text-slate-300 hover:border-sky-500/40 hover:text-sky-200"
            }`}
          >
            {item.label}
            {item.count > 0 && (
              <span
                className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  tab === item.id ? "bg-slate-950/20 text-slate-950" : "bg-sky-500/20 text-sky-200"
                }`}
              >
                {item.count}
              </span>
            )}
          </Link>
        ))}
      </nav>

      {visible.length === 0 ? (
        <p className="glass-card border-dashed p-8 text-center text-sm text-slate-400" data-testid="inbox-empty">
          {tab === "pending" && "No pending review requests. When someone asks you to review a project, it lands here."}
          {tab === "history" && "No answered requests yet. Requests you accept or reject will show up here."}
          {tab === "responses" && "You have not received any responses yet. Requests you send appear here once answered."}
        </p>
      ) : (
        <ul className="space-y-3">
          {visible.map((request) => (
            <RequestRow
              key={request.id}
              request={request}
              showActions={tab === "pending"}
              viewerRole={user.role}
            />
          ))}
        </ul>
      )}

      <p className="text-xs text-slate-500">
        <Link href="/dashboard" className="text-sky-300 underline-offset-2 hover:underline">
          Back to your projects
        </Link>
      </p>
    </main>
  );
}
