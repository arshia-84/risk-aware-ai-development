"use client";

// Delete-project action (Phase 7 dashboard). Calls DELETE /api/projects/[id],
// which re-checks ownership server-side; on success it either redirects
// (project detail page) or refreshes the list (dashboard page).
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";

export function DeleteProjectButton({
  projectId,
  projectName,
  redirectTo,
  fetcher,
}: {
  projectId: string;
  projectName?: string;
  redirectTo?: string;
  fetcher?: typeof fetch;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    const label = projectName ? `"${projectName}"` : "this project";
    if (!window.confirm(`Delete ${label} and all of its analyzed tasks? This cannot be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      const doFetch = fetcher ?? globalThis.fetch;
      const response = await doFetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
      if (!response.ok) {
        let message = `Delete failed (HTTP ${response.status}).`;
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload.error) message = payload.error;
        } catch {
          // keep the HTTP message
        }
        throw new Error(message);
      }
      if (redirectTo) router.push(redirectTo);
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => void handleDelete()}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
        {busy ? "Deleting…" : "Delete project"}
      </button>
      {error && (
        <span role="alert" className="text-xs text-rose-300">
          {error}
        </span>
      )}
    </span>
  );
}

export default DeleteProjectButton;
