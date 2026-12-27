"use client";

// Phase P2: project-detail "Security reviewer" section.
//
// Shows the latest review-request state (none / waiting for @username /
// accepted by @username / rejected by @username / cancelled), lets the
// requester cancel a PENDING ask, and — while no reviewer is pending or
// accepted — offers the two choices: handle approvals myself (any project
// owner — it is the owner's decision) or request another reviewer by
// username + optional message.
//
// Phase P4: ANY existing user can be asked. When the addressed user is a
// developer, the status line says they must opt in (tick "I agree to act as
// security reviewer for this project" in their inbox) before accepting.

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, ShieldCheck, XCircle } from "lucide-react";
import {
  createReviewerRequestFullApi,
  respondReviewerRequestApi,
  type ReviewRequestClient,
} from "@/lib/clientApi";
import { SecurityReviewerFields, type ReviewerChoice } from "./SecurityReviewerFields";

export interface ReviewerRequestSectionProps {
  projectId: string;
  /** Latest request for the project (server-rendered), or null when none was ever sent. */
  latestRequest: ReviewRequestClient | null;
  canSelfReview: boolean;
  currentUsername: string | null;
  /** True when the viewer owns the project (they are the requester). */
  isRequester: boolean;
  fetcher?: typeof fetch;
  onChanged?: () => void;
}

function statusLine(request: ReviewRequestClient | null): string {
  if (!request) return "No security reviewer requested yet.";
  switch (request.status) {
    case "PENDING":
      return request.reviewerRole === "developer"
        ? `Waiting for @${request.reviewerUsername} to respond — as a developer they must opt in to act as this project's security reviewer.`
        : `Waiting for @${request.reviewerUsername} to respond.`;
    case "ACCEPTED":
      return request.reviewerRole === "developer"
        ? `Accepted by @${request.reviewerUsername} — developer reviewer accepted as your designated approver for HIGH-risk tasks.`
        : `Accepted by @${request.reviewerUsername} — your designated security reviewer for HIGH-risk tasks.`;
    case "REJECTED":
      return `Rejected by @${request.reviewerUsername}. You can ask another reviewer.`;
    case "CANCELLED":
      return `Request to @${request.reviewerUsername} was cancelled.`;
  }
}

export function ReviewerRequestSection({
  projectId,
  latestRequest,
  canSelfReview,
  currentUsername,
  isRequester,
  fetcher,
  onChanged,
}: ReviewerRequestSectionProps) {
  const router = useRouter();
  const [choice, setChoice] = useState<ReviewerChoice>(canSelfReview ? "self" : "request");
  const [username, setUsername] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"send" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isPending = latestRequest?.status === "PENDING";
  const isAccepted = latestRequest?.status === "ACCEPTED";
  const showForm = isRequester && !isPending && !isAccepted;

  async function handleSend(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    let reviewerUsername: string;
    if (choice === "self") {
      if (!currentUsername) {
        setError("Your account has no username, so you cannot self-designate. Request another reviewer instead.");
        return;
      }
      reviewerUsername = currentUsername;
    } else {
      reviewerUsername = username.trim().replace(/^@/, "");
      if (!reviewerUsername) {
        setError("Enter the security reviewer's username.");
        return;
      }
      if (message.length > 1_000) {
        setError("The message must be at most 1000 characters.");
        return;
      }
    }

    setBusy("send");
    try {
      const created = await createReviewerRequestFullApi(
        projectId,
        { reviewerUsername, ...(choice === "request" && message.trim() ? { message: message.trim() } : {}) },
        { fetcher },
      );
      const request = created.request;
      setNotice(
        request.status === "ACCEPTED"
          ? "You are now the designated reviewer for HIGH-risk tasks in this project."
          : created.reviewerRole === "developer"
            ? `Request sent to @${request.reviewerUsername}. They are a developer, so they must tick the opt-in checkbox before accepting.`
            : `Request sent to @${request.reviewerUsername}. They will see it in their inbox.`,
      );
      setUsername("");
      setMessage("");
      if (onChanged) onChanged();
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the reviewer request.");
      setBusy(null);
    }
  }

  async function handleCancel() {
    if (!latestRequest || busy) return;
    setError(null);
    setNotice(null);
    setBusy("cancel");
    try {
      await respondReviewerRequestApi(latestRequest.id, "cancel", { fetcher });
      setNotice(`Request to @${latestRequest.reviewerUsername} cancelled.`);
      if (onChanged) onChanged();
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the reviewer request.");
      setBusy(null);
    }
  }

  return (
    <section
      aria-label="Security reviewer"
      className="glass-card space-y-4 p-5"
      data-testid="reviewer-request-section"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
        <ShieldCheck className="h-4 w-4 text-sky-300" aria-hidden />
        Security reviewer
      </h2>

      <p className="text-sm text-slate-300" data-testid="reviewer-status">
        {statusLine(latestRequest)}
        {latestRequest?.message && latestRequest.status !== "PENDING" ? (
          <span className="mt-1 block text-xs text-slate-500">“{latestRequest.message}”</span>
        ) : null}
      </p>

      {latestRequest?.status === "PENDING" && latestRequest.message && (
        <p className="rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-xs text-slate-300">
          <span className="font-medium text-slate-100">Message to @{latestRequest.reviewerUsername}:</span>{" "}
          {latestRequest.message}
        </p>
      )}

      {isPending && isRequester && (
        <button
          type="button"
          onClick={() => void handleCancel()}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy === "cancel" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <XCircle className="h-3.5 w-3.5" aria-hidden />}
          Cancel request
        </button>
      )}

      {showForm && (
        <form onSubmit={(event) => void handleSend(event)} className="space-y-4">
          <SecurityReviewerFields
            idPrefix="project-reviewer"
            choice={choice}
            onChoiceChange={setChoice}
            username={username}
            onUsernameChange={setUsername}
            message={message}
            onMessageChange={setMessage}
            canSelfReview={canSelfReview}
            currentUsername={currentUsername}
          />
          <button
            type="submit"
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none"
          >
            {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            {choice === "self" ? "Handle approvals myself" : "Send reviewer request"}
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}
    </section>
  );
}

export default ReviewerRequestSection;
