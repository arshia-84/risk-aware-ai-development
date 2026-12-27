"use client";

// Phase P4: "Available to act as security reviewer" toggle
// (PATCH /api/user/availability, bound to `User.availableAsReviewer`).
//
// Security reviewers and admins can always act as a project's designated
// reviewer; this flag is the explicit opt-in a *developer* needs (it is also
// set when they tick the checkbox in the inbox and accept a request).

import React, { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { updateReviewerAvailabilityApi } from "@/lib/clientApi";

export interface ReviewerAvailabilityToggleProps {
  /** Server-rendered current value of `User.availableAsReviewer`. */
  initialAvailable: boolean;
  /** The signed-in user's role (developers need the opt-in to accept requests). */
  role?: "developer" | "security_reviewer" | "admin";
  fetcher?: typeof fetch;
  onChanged?: (available: boolean) => void;
}

export function ReviewerAvailabilityToggle({
  initialAvailable,
  role = "developer",
  fetcher,
  onChanged,
}: ReviewerAvailabilityToggleProps) {
  const [available, setAvailable] = useState(initialAvailable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function toggle(next: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await updateReviewerAvailabilityApi(next, { fetcher });
      setAvailable(result.availableAsReviewer);
      setNotice(
        result.availableAsReviewer
          ? "You are now available to act as a security reviewer."
          : "You are no longer available to act as a security reviewer.",
      );
      onChanged?.(result.availableAsReviewer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your reviewer availability.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Security reviewer availability" className="glass-card p-5" data-testid="reviewer-availability">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
        <ShieldCheck className="h-4 w-4 text-sky-300" aria-hidden />
        Security reviewer
      </h2>

      <label className="mt-3 flex items-start gap-2.5 text-sm text-slate-200">
        <input
          type="checkbox"
          checked={available}
          disabled={busy}
          onChange={(event) => void toggle(event.target.checked)}
          className="mt-0.5 accent-sky-400"
          data-testid="reviewer-availability-checkbox"
        />
        <span>
          Available to act as security reviewer
          <span className="mt-0.5 block text-xs text-slate-500">
            {role === "developer"
              ? "Developers must opt in here (or tick the box when accepting a request) before they can approve HIGH-risk tasks for a project."
              : "You can already act as a reviewer; this flag records your availability for project owners."}
          </span>
        </span>
      </label>

      {busy && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-400">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Saving…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}
    </section>
  );
}

export default ReviewerAvailabilityToggle;
