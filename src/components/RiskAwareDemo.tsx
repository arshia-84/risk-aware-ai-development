"use client";

// Risk-Aware AI Development — Live Workspace UI (Phase 4)
//
// Wired directly to real backend APIs (no hardcoded simulated components):
//   - POST /api/projects/analyze       (SSE streaming + JSON fallback)
//   - POST /api/tasks/[id]/execute     (real Phase 2 codegen + static check + sandbox + diff)
//   - POST /api/tasks/[id]/approve     (via ApprovalDrawer)
//   - POST /api/tasks/[id]/reject      (via ApprovalDrawer)
//   - GET  /api/projects/[id]/audit    (chain-verified SHA-256 ledger + JSON/CSV export)
//   - GET  /api/vcs/status             (reports GITHUB_TOKEN configuration explicitly)
//   - POST /api/vcs/pull-request       (Octokit PR policy: LOW ready / MEDIUM draft / HIGH gated)

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useSession } from "next-auth/react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  FileCheck2,
  GitPullRequest,
  Info,
  Layers,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  UserCheck,
} from "lucide-react";
import { AnalysisScanner } from "@/components/analysis/AnalysisScanner";
import { RadialRiskGauge } from "@/components/analysis/RadialRiskGauge";
import {
  ApprovalDrawer,
  DEFAULT_REVIEWER_IDENTITIES,
  type ApprovalDecisionEvent,
} from "@/components/governance/ApprovalDrawer";
import { AuditLedgerDrawer } from "@/components/governance/AuditLedgerDrawer";
import { CodeDiff, type CodeDiffFile } from "@/components/editor/CodeDiff";
import { HandoffPromptSection } from "@/components/handoff/HandoffPromptSection";
import {
  ApiClientError,
  analyzeProjectStream,
  executeTaskApi,
  fetchProjectAuditApi,
  fetchProjectAuditCsvApi,
  fetchVcsStatusApi,
  isDevImpersonationUiEnabled,
  requestTaskPullRequestApi,
} from "@/lib/clientApi";
import type { AnalyzedComponent, PipelineStage, RiskLevel } from "@lib/risk/types";
import { overallTier } from "@lib/risk/scoring";
import type { VcsConfigStatus } from "@lib/vcs/github";
import type {
  ActorRole,
  AuditReportClient,
  DashboardTask,
  RiskFilter,
  TaskPrState,
  UiTaskStatus,
} from "@/types/ui";

// ============================================================================
// CONSTANTS & HELPERS
// ============================================================================

const DEFAULT_PROJECT_ID = "demo-project";

const DEFAULT_PROMPT =
  "Build a project management application with user authentication, team management, task management, and payment integration.";

const PROMPT_PRESETS: ReadonlyArray<{ label: string; prompt: string }> = [
  {
    label: "Auth + Payments + Workspace",
    prompt: DEFAULT_PROMPT,
  },
  {
    label: "Low-Risk UI & CRUD Only",
    prompt:
      "Build a responsive frontend UI dashboard with reusable component cards and standard task management CRUD operations.",
  },
  {
    label: "Stripe Webhook + RBAC + Encryption",
    prompt:
      "Add Stripe billing webhook verification, RBAC admin authorization, and AES encryption key rotation with external API rate limiting.",
  },
];

interface SessionLogEntry {
  id: string;
  timestamp: string;
  actor: "RISK_ENGINE" | "AI_AGENT" | "HUMAN_REVIEWER" | "VCS";
  message: string;
  level: "info" | "success" | "warn" | "danger";
}

const DEFAULT_DIMENSIONS = {
  dataSensitivity: 0,
  authAuthzImpact: 0,
  financialBillingExposure: 0,
  infraSchemaMutation: 0,
  externalApiBlastRadius: 0,
};

const IDLE_PR_STATE: TaskPrState = {
  status: "idle",
  message: "No GitHub PR requested yet.",
  pr: null,
  warnings: [],
  githubConfigured: false,
};

function formatTimestamp(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

function policyLabelFor(level: RiskLevel): "AUTO_BUILD" | "GUARDRAILED" | "HUMAN_GATE" {
  if (level === "LOW") return "AUTO_BUILD";
  if (level === "MEDIUM") return "GUARDRAILED";
  return "HUMAN_GATE";
}

function statusFromAuditDecision(decision: "APPROVED" | "REJECTED" | undefined): {
  status: UiTaskStatus;
  approvedByHuman: boolean;
} {
  if (decision === "APPROVED") return { status: "APPROVED", approvedByHuman: true };
  if (decision === "REJECTED") return { status: "REJECTED", approvedByHuman: false };
  return { status: "PENDING", approvedByHuman: false };
}

function mapAnalyzedComponentToTask(
  comp: AnalyzedComponent,
  projectId: string,
  vcsConfig: VcsConfigStatus | null,
  auditReport: AuditReportClient | null,
): DashboardTask {
  const matchingEntries = (auditReport?.entries ?? []).filter((e) => e.taskId === comp.id);
  const latestEntry = matchingEntries.length > 0 ? matchingEntries[matchingEntries.length - 1] : undefined;

  const gateState =
    comp.riskLevel === "HIGH"
      ? statusFromAuditDecision(latestEntry?.decision)
      : { status: "PENDING" as UiTaskStatus, approvedByHuman: false };

  return {
    id: comp.id,
    projectId,
    title: comp.title,
    domain: comp.domain,
    category: comp.category ?? comp.domain.toUpperCase(),
    affectedLayers: comp.affectedLayers ?? [],
    riskDimensions: comp.riskDimensions ?? DEFAULT_DIMENSIONS,
    riskLevel: comp.riskLevel,
    riskScore: comp.riskScore,
    policyOverride: comp.policyOverride,
    whyRisky: comp.whyRisky,
    whatCouldGoWrong: comp.whatCouldGoWrong,
    blastRadius:
      comp.blastRadius ??
      `${comp.riskLevel} impact across ${(comp.affectedLayers ?? []).join(", ") || "application layer"} (${comp.riskScore}/100).`,
    blastRadiusScore: comp.blastRadiusScore ?? comp.riskScore,
    potentialConsequences: comp.potentialConsequences ?? [comp.whatCouldGoWrong],
    recommendedAction: comp.recommendedAction,
    recommendedMitigations:
      comp.recommendedMitigations && comp.recommendedMitigations.length > 0
        ? [...comp.recommendedMitigations]
        : ["Input validation & boundary enforcement", "Security review & automated tests"],
    status: gateState.status,
    progress: 0,
    approvedByHuman: gateState.approvedByHuman,
    generatedCode: null,
    diff: null,
    verificationSummary: [],
    pipelineEvents: [],
    approvalEntryId: latestEntry?.id,
    approvalEntryHash: latestEntry?.entryHash,
    prState: {
      ...IDLE_PR_STATE,
      githubConfigured: vcsConfig?.githubConfigured ?? false,
    },
  };
}

function applyAuditReportToTasks(tasks: DashboardTask[], auditReport: AuditReportClient | null): DashboardTask[] {
  if (!auditReport) return tasks;
  return tasks.map((task) => {
    const matching = auditReport.entries.filter((e) => e.taskId === task.id);
    if (matching.length === 0) return task;
    const latest = matching[matching.length - 1];

    if (latest.decision === "REJECTED") {
      return {
        ...task,
        status: "REJECTED",
        approvedByHuman: false,
        approvalEntryId: latest.id,
        approvalEntryHash: latest.entryHash,
      };
    }

    const alreadyExecuted =
      task.status === "COMPLETED" ||
      task.status === "PEER_REVIEW" ||
      task.status === "VERIFICATION_PENDING";
    return {
      ...task,
      status: alreadyExecuted ? task.status : task.riskLevel === "HIGH" ? "APPROVED" : task.status,
      approvedByHuman: true,
      approvalEntryId: latest.id,
      approvalEntryHash: latest.entryHash,
    };
  });
}

function RiskBadge({ level }: { level: RiskLevel }) {
  const styles: Record<RiskLevel, string> = {
    LOW: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
    MEDIUM: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    HIGH: "bg-rose-500/10 text-rose-300 border-rose-500/30",
  };
  return (
    <motion.span
      key={level}
      initial={{ scale: 0.92, opacity: 0.7 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ duration: 0.2 }}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${styles[level]}`}
    >
      {level === "LOW" && <ShieldCheck className="h-3 w-3" />}
      {level === "MEDIUM" && <Shield className="h-3 w-3" />}
      {level === "HIGH" && <ShieldAlert className="h-3 w-3" />}
      {level} RISK
    </motion.span>
  );
}

function PolicyTag({ level }: { level: RiskLevel }) {
  const policy = policyLabelFor(level);
  const map: Record<typeof policy, { label: string; cls: string }> = {
    AUTO_BUILD: {
      label: "Auto-Build",
      cls: "bg-cyan-500/10 text-cyan-300 border-cyan-500/25",
    },
    GUARDRAILED: {
      label: "Peer Review",
      cls: "bg-amber-500/10 text-amber-300 border-amber-500/25",
    },
    HUMAN_GATE: {
      label: "Human Gate",
      cls: "bg-rose-500/10 text-rose-300 border-rose-500/25",
    },
  };
  const cfg = map[policy];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${cfg.cls}`}
    >
      {policy === "HUMAN_GATE" && <Lock className="h-2.5 w-2.5" />}
      {cfg.label}
    </span>
  );
}

function StatusPill({ status }: { status: UiTaskStatus }) {
  const map: Record<UiTaskStatus, { label: string; cls: string }> = {
    PENDING: { label: "Pending", cls: "text-slate-400 bg-slate-800/80 border-slate-700" },
    BLOCKED_APPROVAL: {
      label: "Blocked — Approval Gate",
      cls: "text-rose-300 bg-rose-950/60 border-rose-500/35",
    },
    APPROVED: {
      label: "Approved — Unlocked",
      cls: "text-emerald-300 bg-emerald-950/50 border-emerald-500/35",
    },
    RUNNING: { label: "Generating…", cls: "text-cyan-300 bg-cyan-950/60 border-cyan-500/30" },
    PEER_REVIEW: {
      label: "Peer Review Required",
      cls: "text-amber-300 bg-amber-950/50 border-amber-500/35",
    },
    VERIFICATION_PENDING: {
      label: "Verification Pending",
      cls: "text-sky-300 bg-sky-950/50 border-sky-500/30",
    },
    COMPLETED: {
      label: "Verified",
      cls: "text-emerald-300 bg-emerald-950/60 border-emerald-500/30",
    },
    FAILED: { label: "Failed", cls: "text-rose-300 bg-rose-950/60 border-rose-500/35" },
    REJECTED: {
      label: "Rejected / Halted",
      cls: "text-slate-400 bg-slate-900 border-slate-700 line-through",
    },
  };
  const cfg = map[status];
  return (
    <motion.span
      key={status}
      initial={{ opacity: 0.6, y: -2 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      className={`rounded border px-2 py-0.5 font-mono text-[10px] ${cfg.cls}`}
    >
      {cfg.label}
    </motion.span>
  );
}

// ============================================================================
// MAIN WORKSPACE COMPONENT
// ============================================================================

export interface RiskAwareDemoProps {
  /** Injectable fetch implementation for deterministic component/integration tests. */
  fetcher?: typeof fetch;
  /** Optional initial prompt override. */
  initialPrompt?: string;
  /** Skip automatic mount-time API calls (useful in isolated unit tests). */
  autoLoad?: boolean;
}

export default function RiskAwareDemo({
  fetcher,
  initialPrompt = DEFAULT_PROMPT,
  autoLoad = true,
}: RiskAwareDemoProps) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [projectId, setProjectId] = useState(DEFAULT_PROJECT_ID);
  const [phase, setPhase] = useState<"IDLE" | "ANALYZING" | "READY" | "ERROR">("IDLE");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisStages, setAnalysisStages] = useState<PipelineStage[]>([]);
  const [analysisTransport, setAnalysisTransport] = useState<"sse" | "json-fallback" | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState(0);
  const [analysisSource, setAnalysisSource] = useState<"llm" | "fallback" | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [persistedMode, setPersistedMode] = useState<string | null>(null);

  const [components, setComponents] = useState<DashboardTask[]>([]);
  const [overallScore, setOverallScore] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterRisk, setFilterRisk] = useState<RiskFilter>("ALL");

  const [isDeveloping, setIsDeveloping] = useState(false);
  const [activePipelineId, setActivePipelineId] = useState<string | null>(null);

  // Governance & Audit State
  // Phase 6: the acting identity is the signed-in Auth.js session. The dev-only
  // selector state is used only when no session exists and the dev UI flag is on.
  const { data: authSession } = useSession();
  const sessionUser = authSession?.user;
  const sessionIdentity =
    sessionUser?.email && sessionUser.role ? { role: sessionUser.role as ActorRole, email: sessionUser.email } : null;
  const [devRole, setDevRole] = useState<ActorRole>("security_reviewer");
  const [devEmail, setDevEmail] = useState("reviewer@example.com");
  const identityLocked = sessionIdentity !== null;
  const showDevSelector = isDevImpersonationUiEnabled() && !identityLocked;
  const actorRole: ActorRole = sessionIdentity?.role ?? devRole;
  const actorEmail = sessionIdentity?.email ?? devEmail;
  const [auditReport, setAuditReport] = useState<AuditReportClient | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  // VCS Configuration Status (never silent when GITHUB_TOKEN is missing)
  const [vcsConfig, setVcsConfig] = useState<VcsConfigStatus | null>(null);
  const [vcsRepoInput, setVcsRepoInput] = useState("");

  // Drawers
  const [approvalDrawerOpen, setApprovalDrawerOpen] = useState(false);
  const [approvalDrawerTaskId, setApprovalDrawerTaskId] = useState<string | null>(null);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false);

  // Deterministic initial log (avoids Phase 0 SSR/client hydration mismatch)
  const [auditLogs, setAuditLogs] = useState<SessionLogEntry[]>([
    {
      id: "boot-0",
      timestamp: "--:--:--",
      actor: "RISK_ENGINE",
      message: "Risk-Aware AI Development workspace ready — connecting to live APIs.",
      level: "info",
    },
  ]);

  const autoLoadedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const pushLog = useCallback(
    (actor: SessionLogEntry["actor"], message: string, level: SessionLogEntry["level"] = "info") => {
      setAuditLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: formatTimestamp(),
          actor,
          message,
          level,
        },
        ...prev.slice(0, 39),
      ]);
    },
    [],
  );

  // Derived metrics
  const metrics = useMemo(() => {
    const low = components.filter((c) => c.riskLevel === "LOW").length;
    const medium = components.filter((c) => c.riskLevel === "MEDIUM").length;
    const high = components.filter((c) => c.riskLevel === "HIGH").length;
    const completed = components.filter(
      (c) =>
        c.status === "COMPLETED" ||
        c.status === "PEER_REVIEW" ||
        c.status === "VERIFICATION_PENDING",
    ).length;
    const pendingApproval = components.filter(
      (c) => c.riskLevel === "HIGH" && !c.approvedByHuman && c.status !== "REJECTED",
    ).length;
    const computedScore =
      components.length > 0
        ? Math.round(components.reduce((acc, c) => acc + c.riskScore, 0) / components.length)
        : 0;
    return {
      low,
      medium,
      high,
      completed,
      pendingApproval,
      avgScore: overallScore || computedScore,
      overallTier: overallTier(
        components.map((c) => ({
          id: c.id,
          title: c.title,
          domain: c.domain,
          affectedLayers: c.affectedLayers,
          riskDimensions: c.riskDimensions,
          riskScore: c.riskScore,
          riskLevel: c.riskLevel,
          whyRisky: c.whyRisky,
          whatCouldGoWrong: c.whatCouldGoWrong,
          recommendedAction: c.recommendedAction,
          status: "PENDING" as const,
          policyOverride: c.policyOverride,
        })),
      ),
    };
  }, [components, overallScore]);

  const filteredComponents = useMemo(() => {
    if (filterRisk === "ALL") return components;
    return components.filter((c) => c.riskLevel === filterRisk);
  }, [components, filterRisk]);

  const gatedTasks = useMemo(
    () => components.filter((c) => c.riskLevel === "HIGH"),
    [components],
  );

  const selectedComponent = useMemo(
    () => components.find((c) => c.id === selectedId) ?? components[0] ?? null,
    [components, selectedId],
  );

  const approvalDrawerTask = useMemo(
    () => components.find((c) => c.id === approvalDrawerTaskId) ?? null,
    [components, approvalDrawerTaskId],
  );

  // Refresh GET /api/projects/[id]/audit
  const refreshAudit = useCallback(
    async (targetProjectId = projectId, role = actorRole, email = actorEmail) => {
      setAuditLoading(true);
      try {
        const report = await fetchProjectAuditApi(targetProjectId, { role, email }, { fetcher });
        setAuditReport(report);
        setAuditError(null);
        setComponents((prev) => applyAuditReportToTasks(prev, report));
        return report;
      } catch (error) {
        const msg =
          error instanceof ApiClientError
            ? `${error.code ? `${error.code} (HTTP ${error.status}): ` : ""}${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        setAuditReport(null);
        setAuditError(msg);
        return null;
      } finally {
        setAuditLoading(false);
      }
    },
    [projectId, actorRole, actorEmail, fetcher],
  );

  // Load GET /api/vcs/status
  const refreshVcsStatus = useCallback(async () => {
    try {
      const status = await fetchVcsStatusApi({ fetcher });
      setVcsConfig(status);
      if (status.defaultRepo && !vcsRepoInput) {
        setVcsRepoInput(status.defaultRepo);
      }
      return status;
    } catch {
      return null;
    }
  }, [fetcher, vcsRepoInput]);

  // Real POST /api/projects/analyze (SSE stream + JSON fallback) + GET /api/projects/[id]/audit
  const runProjectAnalysis = useCallback(
    async (
      targetPrompt: string,
      targetProjectId: string = DEFAULT_PROJECT_ID,
      actorOverride?: { role: ActorRole; email: string },
    ) => {
      const trimmed = targetPrompt.trim();
      if (trimmed.length < 8) {
        setPhase("ERROR");
        setAnalysisError("Requirement prompt must be at least 8 characters long.");
        pushLog("RISK_ENGINE", "Prompt rejected before API call: minimum 8 characters required.", "danger");
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setIsDeveloping(false);
      setActivePipelineId(null);
      setApprovalDrawerOpen(false);
      setPhase("ANALYZING");
      setAnalysisError(null);
      setAnalysisStages([]);
      setAnalysisTransport(null);
      setAnalysisProgress(8);

      const actor = actorOverride ?? { role: actorRole, email: actorEmail };
      pushLog(
        "RISK_ENGINE",
        `Calling POST /api/projects/analyze (SSE + JSON fallback) for project "${targetProjectId}"...`,
        "info",
      );

      try {
        const auditPromise = fetchProjectAuditApi(targetProjectId, actor, { fetcher })
          .then((report) => {
            setAuditReport(report);
            setAuditError(null);
            return report;
          })
          .catch((err: unknown) => {
            const msg =
              err instanceof ApiClientError
                ? `${err.code ? `${err.code} (HTTP ${err.status}): ` : ""}${err.message}`
                : err instanceof Error
                  ? err.message
                  : String(err);
            setAuditReport(null);
            setAuditError(msg);
            return null;
          });

        const stageLog: PipelineStage[] = [];
        const { result, transport } = await analyzeProjectStream(
          { prompt: trimmed, projectId: targetProjectId, projectName: "Risk-Aware Workspace" },
          {
            fetcher,
            signal: controller.signal,
            onStage: (stage, stageTransport) => {
              setAnalysisTransport(stageTransport);
              stageLog.push(stage);
              setAnalysisStages([...stageLog]);
              const completedCount = new Set(
                stageLog.filter((s) => s.status === "completed").map((s) => s.name),
              ).size;
              const pct =
                stage.status === "completed" && completedCount >= 5
                  ? 100
                  : Math.min(95, Math.max(15, completedCount * 20 + (stage.status === "started" ? 10 : 0)));
              setAnalysisProgress(pct);
            },
          },
        );

        const resolvedProjectId = result.projectId ?? targetProjectId;
        const currentAudit = await auditPromise;

        const vcsStatus = vcsConfig ?? (await refreshVcsStatus());
        const mappedTasks = result.components.map((comp) =>
          mapAnalyzedComponentToTask(comp, resolvedProjectId, vcsStatus, currentAudit),
        );

        setProjectId(resolvedProjectId);
        setPersistedMode(result.persisted ?? null);
        setAnalysisSource(result.source);
        setRequestId(result.requestId);
        setOverallScore(result.overallRiskScore);
        setComponents(mappedTasks);
        setSelectedId((prev) => {
          if (prev && mappedTasks.some((t) => t.id === prev)) return prev;
          const firstHigh = mappedTasks.find((t) => t.riskLevel === "HIGH");
          return firstHigh?.id ?? mappedTasks[0]?.id ?? null;
        });
        setAnalysisProgress(100);
        setPhase("READY");

        const lowCount = mappedTasks.filter((c) => c.riskLevel === "LOW").length;
        const medCount = mappedTasks.filter((c) => c.riskLevel === "MEDIUM").length;
        const highCount = mappedTasks.filter((c) => c.riskLevel === "HIGH").length;

        pushLog(
          "RISK_ENGINE",
          `Analysis complete (${transport.toUpperCase()} · ${result.source} · ${result.persisted ?? "local-registry"}): ${lowCount} LOW, ${medCount} MEDIUM, ${highCount} HIGH — overall ${result.overallRiskScore}/100 (${result.riskTier}).`,
          highCount > 0 ? "warn" : "success",
        );
        if (currentAudit) {
          pushLog(
            "HUMAN_REVIEWER",
            `Audit ledger synced from GET /api/projects/${resolvedProjectId}/audit: ${currentAudit.entries.length} decision(s), chain ${currentAudit.chain.verified ? "VERIFIED" : "BROKEN"}.`,
            currentAudit.chain.verified ? "success" : "danger",
          );
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const msg =
          error instanceof ApiClientError
            ? `${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        setPhase("ERROR");
        setAnalysisError(msg);
        setAnalysisProgress(0);
        pushLog("RISK_ENGINE", `POST /api/projects/analyze failed: ${msg}`, "danger");
      }
    },
    [actorRole, actorEmail, fetcher, pushLog, refreshVcsStatus, vcsConfig],
  );

  // Hydrate VCS config status on mount (read-only) and optionally run initial analysis.
  useEffect(() => {
    if (autoLoadedRef.current) return;
    autoLoadedRef.current = true;
    void (async () => {
      const status = await refreshVcsStatus();
      if (status && !status.githubConfigured) {
        pushLog("VCS", status.reason ?? "GITHUB_TOKEN is not configured — VCS runs in graceful fallback mode.", "warn");
      } else if (status?.githubConfigured) {
        pushLog("VCS", "GITHUB_TOKEN is configured — Octokit pull request creation is enabled.", "success");
      }
      if (autoLoad) {
        await runProjectAnalysis(initialPrompt, DEFAULT_PROJECT_ID);
      }
    })();
  }, [autoLoad, initialPrompt, refreshVcsStatus, runProjectAnalysis, pushLog]);

  // Re-fetch audit whenever acting reviewer role changes (demonstrates real RBAC 403 for developer).
  const handleActorRoleChange = useCallback(
    (nextRole: ActorRole, nextEmail: string) => {
      setDevRole(nextRole);
      setDevEmail(nextEmail);
      void refreshAudit(projectId, nextRole, nextEmail).then((report) => {
        if (report) {
          pushLog(
            "HUMAN_REVIEWER",
            `Switched identity to ${nextRole} (${nextEmail}) — audit ledger accessible (${report.chain.verified ? "VERIFIED" : "BROKEN"}).`,
            "info",
          );
        } else if (nextRole === "developer") {
          pushLog(
            "HUMAN_REVIEWER",
            `Switched identity to developer (${nextEmail}) — GET /api/projects/${projectId}/audit denied (403 FORBIDDEN).`,
            "warn",
          );
        }
      });
    },
    [projectId, refreshAudit, pushLog],
  );

  // Execute a single task via POST /api/tasks/[id]/execute
  const executeSingleTask = useCallback(
    async (task: DashboardTask) => {
      setActivePipelineId(task.id);
      setComponents((prev) =>
        prev.map((c) => (c.id === task.id ? { ...c, status: "RUNNING", progress: 35 } : c)),
      );
      pushLog(
        "AI_AGENT",
        `Executing "${task.title}" via POST /api/tasks/${task.id}/execute (${task.riskLevel} risk)...`,
        "info",
      );

      try {
        const result = await executeTaskApi(
          task.id,
          {
            projectId: task.projectId,
            title: task.title,
            prompt: task.recommendedAction || task.title,
            riskTier: task.riskLevel,
            riskScore: task.riskScore,
            whyRisky: task.whyRisky,
            whatCouldGoWrong: task.whatCouldGoWrong,
            recommendedAction: task.recommendedAction,
            recommendedMitigations: task.recommendedMitigations,
            selectedMitigations: [],
          },
          { fetcher },
        );

        const verifLines: string[] = [];
        if (result.verification) {
          verifLines.push(`Overall verification: ${result.verification.status}`);
          if (result.verification.staticCheck) {
            verifLines.push(
              `Static check (${result.verification.staticCheck.mode ?? "unknown"}): ${result.verification.staticCheck.status ?? "UNKNOWN"}`,
            );
          }
          if (result.verification.tests) {
            verifLines.push(
              `Sandbox tests (${result.verification.tests.mode ?? "unknown"}): ${result.verification.tests.status ?? "UNKNOWN"}${
                result.verification.tests.reason ? ` — ${result.verification.tests.reason}` : ""
              }`,
            );
          }
        }

        let nextStatus: UiTaskStatus = "COMPLETED";
        if (result.state === "BLOCKED_APPROVAL") nextStatus = "BLOCKED_APPROVAL";
        else if (result.state === "REJECTED") nextStatus = "REJECTED";
        else if (result.state === "PEER_REVIEW") nextStatus = "PEER_REVIEW";
        else if (result.state === "VERIFICATION_PENDING") nextStatus = "VERIFICATION_PENDING";
        else if (result.state === "FAILED") nextStatus = "FAILED";

        setComponents((prev) =>
          prev.map((c) => {
            if (c.id !== task.id) return c;
            return {
              ...c,
              status: nextStatus,
              progress: result.blocked ? 0 : 100,
              approvedByHuman: result.approvalStatus === "APPROVED",
              generatedCode: result.generatedCode ?? c.generatedCode,
              diff: result.diff ?? c.diff,
              verificationSummary: verifLines,
              pipelineEvents: result.events ?? [],
              approvalEntryId: result.approvalEntryId ?? c.approvalEntryId,
              approvalEntryHash: result.approvalEntryHash ?? c.approvalEntryHash,
            };
          }),
        );

        if (result.blocked) {
          pushLog("RISK_ENGINE", `Intercepted "${task.title}": ${result.message}`, "danger");
        } else {
          pushLog(
            "AI_AGENT",
            `"${task.title}" -> ${result.state}: ${result.message}`,
            nextStatus === "FAILED" ? "danger" : nextStatus === "PEER_REVIEW" ? "warn" : "success",
          );
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setComponents((prev) =>
          prev.map((c) => (c.id === task.id ? { ...c, status: "FAILED", progress: 0 } : c)),
        );
        pushLog("AI_AGENT", `Execution failed for "${task.title}": ${msg}`, "danger");
      } finally {
        setActivePipelineId(null);
      }
    },
    [fetcher, pushLog],
  );

  // Step 4: Start tiered development pipeline (LOW + MEDIUM via real API; HIGH intercepted)
  const handleStartDevelopment = useCallback(async () => {
    if (isDeveloping || phase === "ANALYZING") return;
    setIsDeveloping(true);

    const highBlocked = components.filter(
      (c) => c.riskLevel === "HIGH" && !c.approvedByHuman && c.status !== "REJECTED",
    );
    if (highBlocked.length > 0) {
      setComponents((prev) =>
        prev.map((c) =>
          c.riskLevel === "HIGH" && !c.approvedByHuman && c.status !== "REJECTED"
            ? { ...c, status: "BLOCKED_APPROVAL" }
            : c,
        ),
      );
      pushLog(
        "RISK_ENGINE",
        `Human Approval Gate enforced: blocked ${highBlocked.length} HIGH-risk task(s) from auto-generation.`,
        "danger",
      );
    }

    const runnable = components.filter(
      (c) =>
        (c.riskLevel === "LOW" || c.riskLevel === "MEDIUM" || (c.riskLevel === "HIGH" && c.approvedByHuman)) &&
        c.status !== "COMPLETED" &&
        c.status !== "PEER_REVIEW" &&
        c.status !== "VERIFICATION_PENDING" &&
        c.status !== "REJECTED",
    );

    if (runnable.length === 0) {
      pushLog("AI_AGENT", "No pending runnable tasks (LOW/MEDIUM or approved HIGH) to execute.", "info");
      setIsDeveloping(false);
      return;
    }

    try {
      for (const task of runnable) {
        await executeSingleTask(task);
      }
    } finally {
      setIsDeveloping(false);
    }
  }, [isDeveloping, phase, components, executeSingleTask, pushLog]);

  // Request GitHub PR via POST /api/vcs/pull-request
  const handleCreatePullRequest = useCallback(
    async (task: DashboardTask, openBlockedDraftPr = false) => {
      pushLog(
        "VCS",
        `Requesting GitHub PR for "${task.title}" (${task.riskLevel} policy) via POST /api/vcs/pull-request...`,
        "info",
      );

      try {
        const result = await requestTaskPullRequestApi(
          {
            taskId: task.id,
            projectId: task.projectId,
            title: task.title,
            prompt: task.recommendedAction || task.title,
            riskTier: task.riskLevel,
            riskScore: task.riskScore,
            whyRisky: task.whyRisky,
            whatCouldGoWrong: task.whatCouldGoWrong,
            recommendedAction: task.recommendedAction,
            blastRadius: task.blastRadius,
            recommendedMitigations: task.recommendedMitigations,
            verificationStatus:
              task.status === "COMPLETED"
                ? "PASS"
                : task.status === "FAILED"
                  ? "FAIL"
                  : task.status === "VERIFICATION_PENDING"
                    ? "SKIPPED"
                    : undefined,
            ...(vcsRepoInput.trim() ? { repo: vcsRepoInput.trim() } : {}),
            ...(openBlockedDraftPr ? { openBlockedDraftPr: true } : {}),
          },
          { fetcher },
        );

        setComponents((prev) =>
          prev.map((c) => {
            if (c.id !== task.id) return c;
            return {
              ...c,
              prState: {
                status: result.status,
                message: result.message,
                policy: result.policy,
                pr: result.pr,
                warnings: result.warnings ?? [],
                githubConfigured: result.githubConfigured,
                updatedAt: formatTimestamp(),
              },
            };
          }),
        );

        if (result.ok && result.pr) {
          pushLog(
            "VCS",
            `${result.pr.draft ? "Draft" : "Ready-to-merge"} PR #${result.pr.number} created for "${task.title}": ${result.pr.htmlUrl}`,
            "success",
          );
        } else if (result.status === "missing_token") {
          pushLog("VCS", `GITHUB_TOKEN missing for "${task.title}": ${result.message}`, "warn");
        } else if (result.status === "blocked") {
          pushLog("VCS", `PR blocked for "${task.title}": ${result.message}`, "danger");
        } else {
          pushLog("VCS", `PR creation notice for "${task.title}": ${result.message}`, "warn");
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        pushLog("VCS", `VCS API request failed for "${task.title}": ${msg}`, "danger");
      }
    },
    [vcsRepoInput, fetcher, pushLog],
  );

  // Open Approval Drawer for a task
  const openApprovalDrawerForTask = useCallback((taskId: string) => {
    setApprovalDrawerTaskId(taskId);
    setApprovalDrawerOpen(true);
  }, []);

  // Handle decision recorded inside ApprovalDrawer
  const handleDecisionRecorded = useCallback(
    (event: ApprovalDecisionEvent) => {
      setComponents((prev) =>
        prev.map((task) => {
          if (task.id !== event.taskId) return task;
          if (event.decision === "APPROVED") {
            return {
              ...task,
              status: "APPROVED",
              progress: 0,
              approvedByHuman: true,
              approvalEntryId: event.entryId,
              approvalEntryHash: event.entryHash,
              prState:
                task.prState.status === "blocked"
                  ? {
                      ...task.prState,
                      status: "idle",
                      message: "Human Approval Gate cleared — ready for guardrailed PR.",
                    }
                  : task.prState,
            };
          }
          return {
            ...task,
            status: "REJECTED",
            progress: 0,
            approvedByHuman: false,
            approvalEntryId: event.entryId,
            approvalEntryHash: event.entryHash,
          };
        }),
      );

      pushLog(
        "HUMAN_REVIEWER",
        `${event.decision} task ${event.taskId} — audit #${event.entryId} · sha256 ${event.entryHash.slice(0, 12)}… · chain ${event.chainVerified ? "VERIFIED" : "BROKEN"}`,
        event.decision === "APPROVED" ? "success" : "danger",
      );
      for (const warning of event.warnings) {
        pushLog("RISK_ENGINE", warning, "warn");
      }
    },
    [pushLog],
  );

  // Export real audit ledger (JSON download or CSV download)
  const handleExportAudit = useCallback(
    async (format: "json" | "csv") => {
      try {
        if (format === "csv") {
          const csvText = await fetchProjectAuditCsvApi(projectId, { role: actorRole, email: actorEmail }, { fetcher });
          const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
          const href = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = href;
          anchor.download = `${projectId}-audit.csv`;
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
          URL.revokeObjectURL(href);
          pushLog(
            "HUMAN_REVIEWER",
            `Exported compliance CSV from GET /api/projects/${projectId}/audit?format=csv.`,
            "success",
          );
          return;
        }

        const report = await fetchProjectAuditApi(projectId, { role: actorRole, email: actorEmail }, { fetcher });
        setAuditReport(report);
        setAuditError(null);
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.download = `${projectId}-audit.json`;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        URL.revokeObjectURL(href);
        pushLog(
          "HUMAN_REVIEWER",
          `Exported compliance JSON (${report.entries.length} entries · chain ${report.chain.verified ? "VERIFIED" : "BROKEN"}).`,
          report.chain.verified ? "success" : "danger",
        );
      } catch (error) {
        const msg =
          error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : String(error);
        pushLog("HUMAN_REVIEWER", `Audit ${format.toUpperCase()} export denied/failed: ${msg}`, "danger");
      }
    },
    [projectId, actorRole, actorEmail, fetcher, pushLog],
  );

  const handleReset = useCallback(() => {
    setPrompt(DEFAULT_PROMPT);
    setFilterRisk("ALL");
    setApprovalDrawerOpen(false);
    setAuditDrawerOpen(false);
    setAuditLogs([
      {
        id: `reset-${Date.now()}`,
        timestamp: formatTimestamp(),
        actor: "RISK_ENGINE",
        message:
          "Workspace reset — re-querying POST /api/projects/analyze and GET /api/projects/demo-project/audit.",
        level: "info",
      },
    ]);
    void runProjectAnalysis(DEFAULT_PROMPT, DEFAULT_PROJECT_ID);
  }, [runProjectAnalysis]);

  const selectedCodeDiffFiles = useMemo<CodeDiffFile[]>(() => {
    if (!selectedComponent) return [];
    if (selectedComponent.generatedCode?.files?.length) {
      return selectedComponent.generatedCode.files.map((f) => ({
        path: f.path,
        content: f.content,
        kind: f.kind,
      }));
    }
    return [
      {
        path: `src/${selectedComponent.id}.ts`,
        kind: "implementation",
        content: `// TEMPLATE PREVIEW (legacy). Not generated code.\n// Task: ${selectedComponent.title} (${selectedComponent.riskLevel} RISK)\n// Use the Handoff Prompt above with your coding agent, or run "Generate Code & Run Checks"\n// (POST /api/tasks/${selectedComponent.id}/execute) to produce reviewed output.\n`,
      },
    ];
  }, [selectedComponent]);

  return (
    <div className="min-h-screen bg-[#070b12] text-slate-100 selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Ambient Radial Glow */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.08),transparent_55%)]" />

      {/* Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#070b12]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 shadow-[0_0_20px_rgba(34,211,238,0.15)]">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-white sm:text-lg">
                  Risk-Aware AI Development
                </h1>
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                  PHASE 4 • LIVE API WORKSPACE
                </span>
                {auditReport && (
                  <button
                    type="button"
                    onClick={() => setAuditDrawerOpen(true)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] transition ${
                      auditReport.chain.verified
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                        : "border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                    }`}
                  >
                    {auditReport.chain.verified ? (
                      <ShieldCheck className="h-3 w-3" />
                    ) : (
                      <ShieldAlert className="h-3 w-3" />
                    )}
                    {auditReport.chain.verified ? "Audit Chain Verified" : "Audit Chain Broken"} (
                    {auditReport.chain.checked})
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-400">
                &ldquo;Let AI Build. Let Risk Decide.&rdquo; — Real Risk Engine, Human Approval Gate, Audit Ledger &amp; Octokit VCS.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAuditDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
            >
              <FileCheck2 className="h-3.5 w-3.5 text-cyan-400" />
              Audit Ledger
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
            <button
              type="button"
              onClick={() => void handleStartDevelopment()}
              disabled={isDeveloping || phase === "ANALYZING" || components.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.3)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {isDeveloping ? "Running Pipeline…" : "Start Development"}
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* VCS Status Banner — fails gracefully & never silent when GITHUB_TOKEN is missing */}
        {vcsConfig && !vcsConfig.githubConfigured && (
          <div
            data-testid="vcs-token-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-950/20 px-4 py-2.5 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                <strong className="font-semibold">VCS Graceful Mode:</strong>{" "}
                {vcsConfig.reason ?? "GITHUB_TOKEN is not configured."}
              </span>
            </div>
            <span className="font-mono text-[10px] text-amber-300/80">
              LOW: ready PR · MEDIUM: draft PR · HIGH: gated/blocked PR
            </span>
          </div>
        )}

        {/* Step 1: Project Requirements Input & SSE Scanner */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
              1 — Requirement Decomposition &amp; Risk Analysis (POST /api/projects/analyze)
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
              {analysisSource && <span>engine: {analysisSource}</span>}
              {persistedMode && <span>· store: {persistedMode}</span>}
            </div>
          </div>

          <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase text-slate-500">Presets:</span>
            {PROMPT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setPrompt(preset.prompt);
                  void runProjectAnalysis(preset.prompt, projectId);
                }}
                disabled={phase === "ANALYZING"}
                className="rounded-md border border-slate-800 bg-[#0b111c] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-cyan-500/40 hover:text-cyan-200 disabled:opacity-50"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={2}
              aria-label="Project requirements prompt"
              className="w-full flex-1 resize-none rounded-lg border border-slate-800 bg-[#0b111c] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-cyan-500/60 focus:ring-2 focus:ring-cyan-500/15"
              placeholder="Describe the software system you want AI to build (min 8 characters)..."
            />
            <button
              type="button"
              onClick={() => void runProjectAnalysis(prompt, projectId)}
              disabled={phase === "ANALYZING"}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-5 py-2.5 text-sm font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
            >
              <Cpu className="h-4 w-4" />
              {phase === "ANALYZING" ? "Analyzing via API…" : "Analyze Project"}
            </button>
          </div>

          {/* Framer Motion SSE Analysis Scanner */}
          <AnalysisScanner
            analyzing={phase === "ANALYZING"}
            stages={analysisStages}
            transport={analysisTransport}
            progress={analysisProgress}
            source={analysisSource}
            requestId={requestId}
          />

          {phase === "ERROR" && analysisError && (
            <div
              role="alert"
              className="mt-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{analysisError}</span>
            </div>
          )}
        </section>

        {/* Step 2: Animated Risk Telemetry Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <RadialRiskGauge score={metrics.avgScore} tier={metrics.overallTier} />
          </div>

          <motion.div layout className="rounded-xl border border-emerald-500/20 bg-emerald-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-300/80">
              Low Risk (Auto)
            </div>
            <motion.div
              key={metrics.low}
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              className="mt-1.5 font-mono text-2xl font-bold text-emerald-300"
            >
              {metrics.low}
            </motion.div>
            <div className="mt-1 text-[11px] text-slate-400">Ready-to-merge PR</div>
          </motion.div>

          <motion.div layout className="rounded-xl border border-amber-500/20 bg-amber-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-amber-300/80">
              Medium Risk
            </div>
            <motion.div
              key={metrics.medium}
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              className="mt-1.5 font-mono text-2xl font-bold text-amber-300"
            >
              {metrics.medium}
            </motion.div>
            <div className="mt-1 text-[11px] text-slate-400">Draft PR · peer review</div>
          </motion.div>

          <motion.div layout className="rounded-xl border border-rose-500/20 bg-rose-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300/80">
              High Risk Gate
            </div>
            <motion.div
              key={metrics.high}
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              className="mt-1.5 font-mono text-2xl font-bold text-rose-300"
            >
              {metrics.high}
            </motion.div>
            <div className="mt-1 text-[11px] text-slate-400">
              {metrics.pendingApproval} awaiting human sign-off
            </div>
          </motion.div>

          <div className="col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:col-span-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Pipeline Progress
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-cyan-300">
              {metrics.completed}
              <span className="text-sm font-normal text-slate-500">/{components.length}</span>
            </div>
            <div className="mt-1 truncate text-[11px] text-slate-400">
              {activePipelineId ? `Running: ${activePipelineId}` : "Idle · ready"}
            </div>
          </div>
        </section>

        {/* Main Workspace Grid: Component Cards + Inspector & Monaco Diff Viewer */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Component List */}
          <div className="space-y-3 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                2 — Decomposed Tasks ({filteredComponents.length})
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 p-1">
                {(["ALL", "LOW", "MEDIUM", "HIGH"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilterRisk(tab)}
                    className={`rounded-md px-2 py-1 font-mono text-[11px] transition ${
                      filterRisk === tab
                        ? "bg-cyan-500/20 text-cyan-200"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <AnimatePresence mode="popLayout">
                {filteredComponents.map((comp) => {
                  const isSelected = selectedComponent?.id === comp.id;
                  return (
                    <motion.button
                      key={comp.id}
                      layout
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.2 }}
                      type="button"
                      onClick={() => setSelectedId(comp.id)}
                      className={`w-full rounded-xl border p-4 text-left transition ${
                        isSelected
                          ? "border-cyan-500/50 bg-slate-900 shadow-[0_0_0_1px_rgba(34,211,238,0.2)]"
                          : "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900/80"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-white">{comp.title}</span>
                          <RiskBadge level={comp.riskLevel} />
                          <PolicyTag level={comp.riskLevel} />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <StatusPill status={comp.status} />
                          <ChevronRight
                            className={`h-4 w-4 transition ${
                              isSelected ? "text-cyan-400" : "text-slate-600"
                            }`}
                          />
                        </div>
                      </div>

                      <p className="mt-1.5 line-clamp-2 text-xs text-slate-400">{comp.whyRisky}</p>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="font-mono">{comp.category}</span>
                        <div className="flex items-center gap-2">
                          {comp.prState.pr?.htmlUrl && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-cyan-300">
                              <GitPullRequest className="h-3 w-3" />
                              PR #{comp.prState.pr.number}
                            </span>
                          )}
                          <span className="font-mono">Score {comp.riskScore}/100</span>
                        </div>
                      </div>
                    </motion.button>
                  );
                })}
              </AnimatePresence>

              {filteredComponents.length === 0 && phase !== "ANALYZING" && (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-6 text-center text-xs text-slate-400">
                  No tasks match the current filter. Click{" "}
                  <strong className="text-slate-200">Analyze Project</strong> to decompose your prompt.
                </div>
              )}
            </div>
          </div>

          {/* Detailed Task Inspector + Monaco Diff Viewer */}
          <div className="lg:col-span-7">
            {selectedComponent ? (
              <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-white">
                        {selectedComponent.title}
                      </h2>
                      <RiskBadge level={selectedComponent.riskLevel} />
                      <PolicyTag level={selectedComponent.riskLevel} />
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      ID: <span className="font-mono text-slate-300">{selectedComponent.id}</span> ·
                      Domain: <span className="font-mono text-slate-300">{selectedComponent.domain}</span>
                    </p>
                  </div>
                  <StatusPill status={selectedComponent.status} />
                </div>

                {/* Threat Summary + Blast Radius Summary */}
                <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2">
                  <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] font-semibold text-cyan-300">
                      <Info className="h-3.5 w-3.5" />
                      WHY THIS RISK LEVEL
                    </div>
                    <p className="leading-relaxed text-slate-300">{selectedComponent.whyRisky}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] font-semibold text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      BLAST RADIUS ({selectedComponent.blastRadiusScore}/100)
                    </div>
                    <p className="leading-relaxed text-slate-300">{selectedComponent.blastRadius}</p>
                  </div>
                </div>

                {selectedComponent.policyOverride && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 px-3 py-2 font-mono text-[11px] text-rose-200">
                    {selectedComponent.policyOverride}
                  </div>
                )}

                {/* Action Bar for Selected Task: Execute / Approval Drawer / Create PR */}
                <div className="flex flex-wrap items-center gap-2">
                  {selectedComponent.riskLevel === "HIGH" && !selectedComponent.approvedByHuman ? (
                    <button
                      type="button"
                      onClick={() => openApprovalDrawerForTask(selectedComponent.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Open Human Approval Drawer
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void executeSingleTask(selectedComponent)}
                      disabled={activePipelineId !== null || selectedComponent.status === "REJECTED"}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3.5 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      {activePipelineId === selectedComponent.id
                        ? "Running Phase 2 Pipeline…"
                        : selectedComponent.generatedCode
                          ? "Re-run Code & Verification"
                          : "Generate Code & Run Checks"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCreatePullRequest(selectedComponent)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
                  >
                    <GitPullRequest className="h-3.5 w-3.5 text-cyan-400" />
                    Request GitHub PR (
                    {selectedComponent.riskLevel === "LOW"
                      ? "Ready"
                      : selectedComponent.riskLevel === "MEDIUM"
                        ? "Draft"
                        : selectedComponent.approvedByHuman
                          ? "Approved"
                          : "Blocked"}
                    )
                  </button>

                  {selectedComponent.riskLevel === "HIGH" &&
                    !selectedComponent.approvedByHuman &&
                    selectedComponent.status !== "REJECTED" && (
                      <button
                        type="button"
                        onClick={() => void handleCreatePullRequest(selectedComponent, true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-200 transition hover:bg-amber-500/20"
                      >
                        Open Blocked Draft PR
                      </button>
                    )}
                </div>

                {/* Handoff Prompt (all tiers): the primary output for any coding agent. */}
                <HandoffPromptSection
                  taskId={selectedComponent.id}
                  riskLevel={selectedComponent.riskLevel}
                  approvedByHuman={selectedComponent.approvedByHuman}
                  fetcher={fetcher}
                />

                {/* Legacy Monaco code viewer. Shown as a template preview unless real
                    pipeline output exists; it is not the handoff prompt. */}
                <div className="space-y-1.5" data-testid="legacy-code-preview">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                    {selectedComponent.generatedCode?.files?.length
                      ? "Generated code (legacy pipeline output)"
                      : "Template preview (legacy). Not generated code."}
                  </p>
                <CodeDiff
                  taskId={selectedComponent.id}
                  taskTitle={selectedComponent.title}
                  files={selectedCodeDiffFiles}
                  unifiedDiff={selectedComponent.diff}
                  prUrl={selectedComponent.prState.pr?.htmlUrl ?? null}
                  prDraft={selectedComponent.prState.pr?.draft}
                  prStatus={
                    selectedComponent.prState.status === "idle"
                      ? selectedComponent.riskLevel === "HIGH" && !selectedComponent.approvedByHuman
                        ? "PR blocked until Human Approval Gate clears"
                        : selectedComponent.riskLevel === "MEDIUM"
                          ? "Draft PR requiring peer review"
                          : "Ready-to-merge PR eligible (never auto-merged)"
                      : selectedComponent.prState.message
                  }
                  githubNotice={
                    selectedComponent.prState.status === "missing_token"
                      ? `${selectedComponent.prState.message}${
                          selectedComponent.prState.warnings.length > 0
                            ? ` · ${selectedComponent.prState.warnings.join(" · ")}`
                            : ""
                        }`
                      : selectedComponent.prState.warnings.length > 0
                        ? selectedComponent.prState.warnings.join(" · ")
                        : vcsConfig && !vcsConfig.githubConfigured
                          ? "GITHUB_TOKEN missing — PR creation will fail gracefully until configured."
                          : null
                  }
                />
                </div>

                {/* Verification & Sandbox Output */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                    Verification &amp; Sandbox Output
                  </div>
                  <div className="space-y-1 rounded-lg border border-slate-800 bg-[#060910] p-3 font-mono text-[11px]">
                    {selectedComponent.verificationSummary.length > 0 ? (
                      selectedComponent.verificationSummary.map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.includes("PASS")
                              ? "text-emerald-300"
                              : line.includes("SKIPPED")
                                ? "text-amber-300"
                                : line.includes("FAIL")
                                  ? "text-rose-300"
                                  : "text-slate-300"
                          }
                        >
                          {line}
                        </div>
                      ))
                    ) : (
                      <div className="text-slate-500">
                        {selectedComponent.riskLevel === "HIGH" && !selectedComponent.approvedByHuman
                          ? "Execution locked until Human Approval Gate clears."
                          : 'Click "Generate Code & Run Checks" or "Start Development" to execute real static analysis & sandbox checks.'}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 text-xs text-slate-400">
                Run an analysis to inspect decomposed components and generated diffs.
              </div>
            )}
          </div>
        </section>

        {/* Step 3: Human Approval Gate Queue (Replaces old inline 3-card gate with Drawer launcher!) */}
        <section className="space-y-3 rounded-xl border border-rose-500/25 bg-rose-950/10 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-rose-400" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-rose-200">
                3 — Human Approval Gate (High-Risk Interceptions)
              </h2>
            </div>
            <span className="font-mono text-xs text-rose-300/80">
              RBAC enforced by POST /api/tasks/[id]/approve|reject · SHA-256 ledger
            </span>
          </div>

          {/* Acting reviewer selector & Audit export bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-[#0b111c] px-3 py-2">
            <UserCheck className="h-3.5 w-3.5 text-slate-400" />
            {identityLocked && sessionIdentity ? (
              <>
                <UserCheck className="h-3.5 w-3.5 text-cyan-400" />
                <span className="text-[11px] text-slate-300">
                  Signed in as <span className="font-mono text-slate-100">{sessionIdentity.email}</span> ·{" "}
                  <span className="font-mono text-cyan-300">{sessionIdentity.role}</span>
                </span>
                <span className="text-[11px] text-slate-500">Role enforced server-side (developer → 403).</span>
              </>
            ) : showDevSelector ? (
              <>
                <label htmlFor="workspace-actor-role" className="text-[11px] text-slate-400">
                  Acting as (dev only)
                </label>
                <select
                  id="workspace-actor-role"
                  value={actorRole}
                  onChange={(e) => {
                    const next = DEFAULT_REVIEWER_IDENTITIES.find((i) => i.role === e.target.value);
                    handleActorRoleChange(e.target.value as ActorRole, next?.email ?? actorEmail);
                  }}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 outline-none transition focus:border-cyan-500/60"
                >
                  {DEFAULT_REVIEWER_IDENTITIES.map((identity) => (
                    <option key={identity.role} value={identity.role}>
                      {identity.label}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-slate-500">Role checked server-side (developer → 403).</span>
              </>
            ) : (
              <>
                <UserCheck className="h-3.5 w-3.5 text-slate-400" />
                <span className="text-[11px] text-slate-300">
                  Not signed in. Approving tasks and exporting the audit ledger require a security reviewer or admin
                  account.
                </span>
                <Link
                  href="/login?callbackUrl=%2Fdemo"
                  className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                >
                  Sign in
                </Link>
              </>
            )}

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void refreshAudit()}
                disabled={auditLoading}
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-cyan-500/50 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${auditLoading ? "animate-spin" : ""}`} />
                Refresh Audit
              </button>
              <button
                type="button"
                onClick={() => void handleExportAudit("json")}
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                <Download className="h-3 w-3" />
                Audit JSON
              </button>
              <button
                type="button"
                onClick={() => void handleExportAudit("csv")}
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                <Download className="h-3 w-3" />
                Audit CSV
              </button>
            </div>
          </div>

          {/* Gated High-Risk Queue -> launches Approval Drawer */}
          {gatedTasks.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {gatedTasks.map((task) => (
                <motion.div
                  key={task.id}
                  layout
                  className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0b111c] p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-white">{task.title}</h3>
                        <p className="font-mono text-[11px] text-slate-400">
                          Score {task.riskScore}/100 · Blast Radius {task.blastRadiusScore}/100
                        </p>
                      </div>
                      <StatusPill status={task.status} />
                    </div>
                    <p className="line-clamp-2 text-xs text-slate-300">{task.whyRisky}</p>
                    {task.approvalEntryHash && (
                      <div className="font-mono text-[10px] text-emerald-300">
                        Audit #{task.approvalEntryId} · {task.approvalEntryHash.slice(0, 12)}…
                      </div>
                    )}
                  </div>

                  <div className="mt-3 flex items-center gap-2 border-t border-slate-800/80 pt-3">
                    <button
                      type="button"
                      onClick={() => openApprovalDrawerForTask(task.id)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Open Approval Drawer
                    </button>
                  </div>
                </motion.div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/15 px-4 py-3 text-xs text-emerald-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>
                  No HIGH-risk components detected for this requirement. Deterministic policy engine allows LOW/MEDIUM autonomy only.
                </span>
              </div>
            </div>
          )}
        </section>

        {/* Compact Live Session + Audit Status Log */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 lg:col-span-2">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-mono text-xs font-medium uppercase tracking-wider text-slate-400">
                <Activity className="h-3.5 w-3.5 text-cyan-400" />
                Live Autonomy &amp; Governance Event Log
              </span>
              <span className="font-mono text-[11px] text-slate-500">Session Telemetry</span>
            </div>
            <div className="max-h-40 space-y-1.5 overflow-y-auto font-mono text-[11px]">
              {auditLogs.map((entry) => {
                const color =
                  entry.level === "success"
                    ? "text-emerald-300"
                    : entry.level === "danger"
                      ? "text-rose-300"
                      : entry.level === "warn"
                        ? "text-amber-300"
                        : "text-slate-300";
                return (
                  <div key={entry.id} className="flex items-start gap-2">
                    <span className="shrink-0 text-slate-500">[{entry.timestamp}]</span>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">
                      {entry.actor}
                    </span>
                    <span className={color}>{entry.message}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-xs font-medium uppercase tracking-wider text-slate-400">
                Audit Ledger Snapshot
              </span>
              <button
                type="button"
                onClick={() => setAuditDrawerOpen(true)}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-cyan-300 hover:text-cyan-200"
              >
                View All
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            {auditError ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 text-[11px] text-amber-200">
                {auditError}
              </div>
            ) : auditReport ? (
              <div className="space-y-1.5 text-xs">
                <div
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                    auditReport.chain.verified
                      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                      : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                  }`}
                >
                  {auditReport.chain.verified ? (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  )}
                  {auditReport.chain.verified ? "SHA-256 Chain Verified" : "Chain Broken"}
                </div>
                <div className="font-mono text-[11px] text-slate-300">
                  Decisions: {auditReport.chain.checked} · Store: {auditReport.store.kind}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-500">
                  Head: {auditReport.chain.headHash ?? "none"}
                </div>
                <div className="text-[11px] text-slate-400">
                  {auditReport.store.description ?? auditReport.store.note ?? "Local audit ledger"}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No audit ledger loaded yet.</p>
            )}
          </div>
        </section>
      </main>

      {/* Human Approval Gate Slide-Over Drawer (Deliverable 3) */}
      <ApprovalDrawer
        open={approvalDrawerOpen}
        task={approvalDrawerTask}
        onClose={() => setApprovalDrawerOpen(false)}
        actorRole={actorRole}
        actorEmail={actorEmail}
        onActorRoleChange={handleActorRoleChange}
        identityLocked={identityLocked}
        showDevSelector={showDevSelector}
        auditReport={auditReport}
        auditLoading={auditLoading}
        auditError={auditError}
        onAuditUpdated={(report, error) => {
          setAuditReport(report);
          setAuditError(error);
          if (report) {
            setComponents((prev) => applyAuditReportToTasks(prev, report));
          }
        }}
        onRefreshAudit={async () => {
          await refreshAudit();
        }}
        onDecisionRecorded={handleDecisionRecorded}
        fetcher={fetcher}
      />

      {/* Full Governance Audit Ledger Drawer */}
      <AuditLedgerDrawer
        open={auditDrawerOpen}
        projectId={projectId}
        onClose={() => setAuditDrawerOpen(false)}
        auditReport={auditReport}
        auditLoading={auditLoading}
        auditError={auditError}
        onRefresh={() => void refreshAudit()}
        onExportJson={() => void handleExportAudit("json")}
        onExportCsv={() => void handleExportAudit("csv")}
      />
    </div>
  );
}
