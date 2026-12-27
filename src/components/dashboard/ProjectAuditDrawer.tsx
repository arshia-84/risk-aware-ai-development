"use client";

// Audit drawer for the project detail page (Phase P1).
//
// The chain-verified report is built on the server and handed to this client
// component, so opening the drawer costs no request. "Refresh" re-reads
// GET /api/projects/[id]/audit (the RBAC-checked source of truth) and the
// JSON/CSV buttons hit the same endpoint's export formats.
import React, { useState } from "react";
import { FileCheck2 } from "lucide-react";
import { AuditLedgerDrawer } from "@/components/governance/AuditLedgerDrawer";
import type { AuditReportClient } from "@/types/ui";

export function ProjectAuditDrawer({
  initialReport,
  canExport,
}: {
  initialReport: AuditReportClient;
  /** Export requires the reviewer/admin role or project ownership (server enforces). */
  canExport: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<AuditReportClient>(initialReport);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const auditUrl = `/api/projects/${encodeURIComponent(initialReport.projectId)}/audit`;

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(auditUrl, { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as
        | (AuditReportClient & { error?: string })
        | null;
      if (!response.ok || !payload) {
        throw new Error(payload?.error ?? `Audit request failed (HTTP ${response.status}).`);
      }
      setReport(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Audit request failed.");
    } finally {
      setLoading(false);
    }
  }

  function download(format: "json" | "csv") {
    // Session cookie authenticates the export; the browser handles the download.
    window.location.href = `${auditUrl}?format=${format}`;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
      >
        <FileCheck2 className="h-3.5 w-3.5 text-cyan-300" aria-hidden />
        Open audit drawer
      </button>
      <AuditLedgerDrawer
        open={open}
        projectId={report.projectId}
        onClose={() => setOpen(false)}
        auditReport={report}
        auditLoading={loading}
        auditError={error}
        onRefresh={() => void refresh()}
        onExportJson={canExport ? () => download("json") : () => undefined}
        onExportCsv={canExport ? () => download("csv") : () => undefined}
      />
    </>
  );
}

export default ProjectAuditDrawer;
