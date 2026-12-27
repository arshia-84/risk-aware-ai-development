"use client";

// Phase P2: Accept/Reject buttons for one inbox row, plus the mount-time
// "mark my notifications read" effect for the inbox page (so the account
// header badge clears once the user has actually looked).
//
// Phase P4: a `developer` may act as the project's security reviewer once they
// explicitly opt in. The row therefore shows an "I agree to act as security
// reviewer for this project" checkbox; Accept is disabled until it is ticked,
// and the tick is sent as `availableAsReviewer: true` so the API persists
// `User.availableAsReviewer`. Security reviewers/admins do not need it (but the
// checkbox is still shown, and ticking it records the preference too).

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { respondReviewerRequestApi } from "@/lib/clientApi";

export type InboxViewerRole = "developer" | "security_reviewer" | "admin";

export function InboxRequestActions({
  requestId,
  reviewerUsername,
  viewerRole = "security_reviewer",
  fetcher,
  onResponded,
}: {
  requestId: string;
  reviewerUsername: string;
  /** Phase P4: the signed-in user's role — a developer must tick the opt-in box. */
  viewerRole?: InboxViewerRole;
  fetcher?: typeof fetch;
  onResponded?: (status: "ACCEPTED" | "REJECTED") => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const optInRequired = viewerRole === "developer";
  const acceptBlocked = optInRequired && !agreed;

  async function respond(action: "accept" | "reject") {
    if (busy) return;
    if (action === "accept" && acceptBlocked) {
      setError("Tick “I agree to act as security reviewer for this project” to accept.");
      return;
    }
    setError(null);
    setBusy(action);
    try {
      const updated = await respondReviewerRequestApi(requestId, action, {
        fetcher,
        ...(action === "accept" && agreed ? { body: { availableAsReviewer: true } } : {}),
      });
      if (onResponded) onResponded(updated.status === "ACCEPTED" ? "ACCEPTED" : "REJECTED");
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} this request.`);
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <label
        className="flex items-start gap-2 text-[11px] text-slate-300"
        data-testid="reviewer-opt-in"
      >
        <input
          type="checkbox"
          checked={agreed}
          onChange={(event) => {
            setAgreed(event.target.checked);
            if (event.target.checked) setError(null);
          }}
          aria-describedby={`${requestId}-opt-in-hint`}
          className="mt-0.5 accent-emerald-400"
          data-testid="reviewer-opt-in-checkbox"
        />
        <span>
          I agree to act as security reviewer for this project
          <span id={`${requestId}-opt-in-hint`} className="mt-0.5 block text-slate-500">
            {optInRequired
              ? "Required for developer accounts: accepting makes you the designated approver for HIGH-risk tasks here."
              : "Optional — ticking it also marks you as available to act as a security reviewer."}
          </span>
        </span>
      </label>

      <span className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void respond("accept")}
          disabled={busy !== null || acceptBlocked}
          title={acceptBlocked ? "Tick the opt-in checkbox to accept" : undefined}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          aria-label={`Accept review request from @${reviewerUsername}`}
        >
          {busy === "accept" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
          )}
          Accept
        </button>
        <button
          type="button"
          onClick={() => void respond("reject")}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
          aria-label={`Reject review request from @${reviewerUsername}`}
        >
          {busy === "reject" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <XCircle className="h-3.5 w-3.5" aria-hidden />
          )}
          Reject
        </button>
        {acceptBlocked && (
          <span className="text-[11px] text-amber-300" data-testid="reviewer-opt-in-required">
            Opt-in required to accept
          </span>
        )}
        {error && (
          <span role="alert" className="w-full text-xs text-rose-200">
            {error}
          </span>
        )}
      </span>
    </div>
  );
}

/** Marks the viewer's notifications read once when the inbox mounts. */
export function MarkNotificationsRead({ fetcher }: { fetcher?: typeof fetch }) {
  const router = useRouter();
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const run = fetcher ?? globalThis.fetch;
    run("/api/notifications/read", { method: "POST", headers: { "Content-Type": "application/json" } })
      .then(() => router.refresh())
      .catch(() => undefined);
  }, [fetcher, router]);

  return null;
}

export default InboxRequestActions;
