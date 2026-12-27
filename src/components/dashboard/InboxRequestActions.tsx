"use client";

// Phase P2: Accept/Reject buttons for one inbox row, plus the mount-time
// "mark my notifications read" effect for the inbox page (so the account
// header badge clears once the user has actually looked).

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { respondReviewerRequestApi } from "@/lib/clientApi";

export function InboxRequestActions({
  requestId,
  reviewerUsername,
  fetcher,
  onResponded,
}: {
  requestId: string;
  reviewerUsername: string;
  fetcher?: typeof fetch;
  onResponded?: (status: "ACCEPTED" | "REJECTED") => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function respond(action: "accept" | "reject") {
    if (busy) return;
    setError(null);
    setBusy(action);
    try {
      const updated = await respondReviewerRequestApi(requestId, action, { fetcher });
      if (onResponded) onResponded(updated.status === "ACCEPTED" ? "ACCEPTED" : "REJECTED");
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} this request.`);
      setBusy(null);
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void respond("accept")}
        disabled={busy !== null}
        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
        aria-label={`Accept review request from @${reviewerUsername}`}
      >
        {busy === "accept" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}
        Accept
      </button>
      <button
        type="button"
        onClick={() => void respond("reject")}
        disabled={busy !== null}
        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
        aria-label={`Reject review request from @${reviewerUsername}`}
      >
        {busy === "reject" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <XCircle className="h-3.5 w-3.5" aria-hidden />}
        Reject
      </button>
      {error && (
        <span role="alert" className="w-full text-xs text-rose-200">
          {error}
        </span>
      )}
    </span>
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
