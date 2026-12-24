"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import {
  ShieldAlert,
  ShieldCheck,
  Shield,
  Cpu,
  Play,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Lock,
  Code2,
  Terminal,
  Sparkles,
  ChevronRight,
  AlertTriangle,
  UserCheck,
  Activity,
  Layers,
  Info,
} from "lucide-react";

// ============================================================================
// TYPES & DOMAIN MODELS
// ============================================================================

type RiskLevel = "LOW" | "MEDIUM" | "HIGH";
type AutonomyPolicy = "AUTO_BUILD" | "GUARDRAILED" | "HUMAN_GATE";
type TaskStatus =
  | "PENDING"
  | "QUEUED_APPROVAL"
  | "BUILDING"
  | "TESTING"
  | "COMPLETED"
  | "REJECTED";

interface ComponentTask {
  id: string;
  name: string;
  category: "UI" | "CRUD" | "SECURITY" | "DATA" | "PAYMENTS" | "API";
  riskLevel: RiskLevel;
  policy: AutonomyPolicy;
  riskScore: number; // 0 - 100 individual risk contribution
  summary: string;
  recommendedAction: string;
  // Detailed Risk Explanation (Step 3)
  whyRiskLevel: string;
  whatCouldGoWrong: string;
  // Human Approval Metadata (Step 5)
  potentialConsequences: string[];
  recommendedSecurityMeasures: string[];
  // Simulation Artifacts (Step 4)
  codeSnippet: string;
  testCases: string[];
  status: TaskStatus;
  progress: number; // 0 - 100
  testOutput: string[];
  approvedByHuman?: boolean;
}

interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: "RISK_ENGINE" | "AI_AGENT" | "HUMAN_REVIEWER";
  message: string;
  level: "info" | "success" | "warn" | "danger";
}

// ============================================================================
// DEFAULT PROMPT & LOCAL SIMULATED KNOWLEDGE BASE
// ============================================================================

const DEFAULT_PROMPT =
  "Build a project management application with user authentication, team management, task management, and payment integration.";

const ANALYSIS_STAGES = [
  "Parsing natural language requirements & domain entities...",
  "Extracting architecture graph & blast-radius dependencies...",
  "Scoring security, financial, and privilege-escalation exposure...",
  "Applying autonomy policy gates (Auto-Build / Guardrail / Human Gate)...",
];

function formatTime(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

// ============================================================================
// HUMAN GATE WIRING (Phase 3 — real governance endpoints)
// ============================================================================

/**
 * Identities the demo can act as. The role is sent as a claim and re-checked
 * server-side: RBAC lives in `lib/auth/rbac.ts`, never in this component.
 */
const REVIEWER_IDENTITIES = [
  {
    role: "security_reviewer",
    email: "reviewer@example.com",
    label: "Security Reviewer (reviewer@example.com)",
  },
  { role: "admin", email: "admin@example.com", label: "Admin (admin@example.com)" },
  {
    role: "developer",
    email: "developer@example.com",
    label: "Developer (developer@example.com) — expected 403",
  },
] as const;

type DemoActorRole = (typeof REVIEWER_IDENTITIES)[number]["role"];

const DEFAULT_GATE_RATIONALE =
  "Reviewed the risk snapshot and recommended controls with the security team.";

interface GateApiResponse {
  code?: string;
  error?: string;
  entry?: { id?: string; entryHash?: string };
  chain?: { verified?: boolean; checked?: number };
  sideEffects?: { warnings?: string[] } | null;
}

/**
 * Generates the mandatory 7 core components across LOW, MEDIUM, and HIGH risk,
 * with subtle keyword-aware context enrichment so edits to the prompt feel responsive.
 */
function buildSimulatedComponents(prompt: string): ComponentTask[] {
  const lower = prompt.toLowerCase();
  const hasTeams = lower.includes("team") || lower.includes("org") || lower.includes("workspace");
  const hasPayments = lower.includes("payment") || lower.includes("billing") || lower.includes("stripe");
  const hasAuth = lower.includes("auth") || lower.includes("login") || lower.includes("sso");
  const hasTasks = lower.includes("task") || lower.includes("project") || lower.includes("kanban");

  return [
    {
      id: "ui-components",
      name: "UI Components",
      category: "UI",
      riskLevel: "LOW",
      policy: "AUTO_BUILD",
      riskScore: 12,
      summary: hasTasks
        ? "Kanban boards, task cards, modals, and responsive navigation shells."
        : "Reusable layout primitives, tables, forms, and design tokens.",
      recommendedAction: "Auto-generate with AI + standard lint & snapshot checks.",
      whyRiskLevel:
        "Presentation-layer components operate on client-side view state and do not directly execute privileged mutations or touch secrets.",
      whatCouldGoWrong:
        "Minor layout regressions, inconsistent spacing, or missing accessibility attributes—easily caught in preview and reversible.",
      potentialConsequences: [
        "Temporary visual misalignment on mobile viewports",
        "Non-blocking UI state glitches",
      ],
      recommendedSecurityMeasures: [
        "Escaped JSX rendering (default React XSS protection)",
        "Strict TypeScript props & aria labels",
      ],
      codeSnippet: `export function TaskCard({ title, status }: { title: string; status: string }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-slate-100">{title}</span>
        <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300">{status}</span>
      </div>
    </div>
  );
}`,
      testCases: [
        "renders task title and status badge",
        "matches accessible card role snapshot",
      ],
      status: "PENDING",
      progress: 0,
      testOutput: [],
    },
    {
      id: "basic-crud",
      name: "Basic CRUD Operations",
      category: "CRUD",
      riskLevel: "LOW",
      policy: "AUTO_BUILD",
      riskScore: 18,
      summary: hasTasks
        ? "Create, read, update, and archive endpoints for projects and tasks."
        : "Standard create, read, update, and delete service handlers.",
      recommendedAction: "Auto-generate with AI + parameterized query templates.",
      whyRiskLevel:
        "Standard entity lifecycle operations follow deterministic patterns and sit behind upstream auth/permission middleware.",
      whatCouldGoWrong:
        "Duplicate records on retry, stale optimistic updates, or pagination off-by-one errors.",
      potentialConsequences: [
        "Stale UI lists until refresh",
        "Transient 409 conflict responses",
      ],
      recommendedSecurityMeasures: [
        "Idempotency keys on POST mutations",
        "Parameterized ORM queries",
      ],
      codeSnippet: `export async function listTasks(projectId: string) {
  if (!projectId) throw new Error("projectId is required");
  return db.tasks.findMany({
    where: { projectId },
    orderBy: { updatedAt: "desc" },
  });
}`,
      testCases: [
        "returns ordered tasks for valid projectId",
        "throws validation error when projectId missing",
      ],
      status: "PENDING",
      progress: 0,
      testOutput: [],
    },
    {
      id: "db-permissions",
      name: "Database Permissions",
      category: "DATA",
      riskLevel: "MEDIUM",
      policy: "GUARDRAILED",
      riskScore: 54,
      summary: hasTeams
        ? "Row-level security rules isolating multi-tenant team workspaces."
        : "Schema grants, role policies, and tenant isolation rules.",
      recommendedAction: "Generate draft policy; run guardrail review before rollout.",
      whyRiskLevel:
        "Misconfigured row-level policies can silently expose cross-tenant records or lock out legitimate background jobs.",
      whatCouldGoWrong:
        "Overly permissive SELECT/UPDATE policies leaking another workspace's tasks, or overly strict policies breaking migrations.",
      potentialConsequences: [
        "Cross-tenant data exposure in multi-user environments",
        "Service outage during schema migration",
      ],
      recommendedSecurityMeasures: [
        "Enforce tenant_id predicate on every policy",
        "Dry-run migration in isolated staging branch",
      ],
      codeSnippet: `CREATE POLICY team_isolation_policy ON tasks
  USING (team_id = current_setting('app.current_team_id')::uuid);`,
      testCases: [
        "blocks cross-tenant SELECT in simulated RLS check",
        "allows owner read/write within active workspace",
      ],
      status: "PENDING",
      progress: 0,
      testOutput: [],
    },
    {
      id: "api-validation",
      name: "API Validation",
      category: "API",
      riskLevel: "MEDIUM",
      policy: "GUARDRAILED",
      riskScore: 48,
      summary: "Request schema enforcement, payload size limits, and error sanitization.",
      recommendedAction: "Auto-draft schemas; verify edge-case payloads with reviewer.",
      whyRiskLevel:
        "Weak input boundaries enable malformed payloads, mass-assignment bugs, or verbose stack-trace leakage.",
      whatCouldGoWrong:
        "Unvalidated extra fields mutating internal flags, or overly strict schemas rejecting valid client payloads.",
      potentialConsequences: [
        "Mass-assignment of internal status fields",
        "Elevated 400/500 error rates on clients",
      ],
      recommendedSecurityMeasures: [
        "Strict allow-listed Zod/JSON schemas",
        "Strip unknown keys & cap body size",
      ],
      codeSnippet: `const CreateTaskSchema = z.object({
  title: z.string().min(1).max(140),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
}).strict();`,
      testCases: [
        "rejects empty title with 400",
        "strips unapproved extra properties",
      ],
      status: "PENDING",
      progress: 0,
      testOutput: [],
    },
    {
      id: "authentication",
      name: "Authentication",
      category: "SECURITY",
      riskLevel: "HIGH",
      policy: "HUMAN_GATE",
      riskScore: 88,
      summary: hasAuth
        ? "Session issuance, password hashing, MFA, and token rotation flows."
        : "Identity verification, cookie flags, and session lifecycle.",
      recommendedAction: "HOLD — Requires human security approval before code merge.",
      whyRiskLevel:
        "Auth flaws compromise every user account simultaneously; AI-generated token or cookie logic carries high cryptographic risk.",
      whatCouldGoWrong:
        "Weak session TTLs, missing HttpOnly/SameSite flags, timing leaks, or broken refresh-token rotation.",
      potentialConsequences: [
        "Account takeover (ATO) across user base",
        "Replayable session tokens after logout",
      ],
      recommendedSecurityMeasures: [
        "Argon2id/bcrypt hashing & short-lived access tokens",
        "HttpOnly, Secure, SameSite=Lax cookies + MFA review",
      ],
      codeSnippet: `export async function issueSession(userId: string) {
  // HUMAN GATE: Verify KMS signing key & cookie attributes before deploy
  return signSessionToken({ sub: userId, ttlSec: 900, strictSameSite: true });
}`,
      testCases: [
        "rejects expired or tampered session token",
        "rotates refresh token on single use",
      ],
      status: "QUEUED_APPROVAL",
      progress: 0,
      testOutput: [],
    },
    {
      id: "payment-integration",
      name: "Payment Integration",
      category: "PAYMENTS",
      riskLevel: "HIGH",
      policy: "HUMAN_GATE",
      riskScore: 94,
      summary: hasPayments
        ? "Subscription checkout, webhook signature checks, and invoice state sync."
        : "Billing intents, webhook verification, and refund guards.",
      recommendedAction: "HOLD — Requires human finance/security sign-off.",
      whyRiskLevel:
        "Direct financial impact: bugs can double-charge customers, grant unpaid upgrades, or drop webhook reconciliation.",
      whatCouldGoWrong:
        "Missing webhook HMAC verification allowing forged 'paid' events, or non-idempotent retries causing duplicate charges.",
      potentialConsequences: [
        "Direct revenue loss or unauthorized refunds",
        "Chargebacks and compliance/PCI audit failures",
      ],
      recommendedSecurityMeasures: [
        "Verify raw-body webhook HMAC signatures",
        "Enforce idempotency keys & ledger reconciliation",
      ],
      codeSnippet: `export async function handleBillingWebhook(rawBody: string, sig: string) {
  // HUMAN GATE: Confirm webhook secret & idempotency store
  if (!verifyHmacSignature(rawBody, sig)) throw new Error("Invalid signature");
  return reconcileSubscriptionEvent(rawBody);
}`,
      testCases: [
        "rejects forged webhook signature",
        "deduplicates replayed event.id",
      ],
      status: "QUEUED_APPROVAL",
      progress: 0,
      testOutput: [],
    },
    {
      id: "authorization-system",
      name: "Authorization System",
      category: "SECURITY",
      riskLevel: "HIGH",
      policy: "HUMAN_GATE",
      riskScore: 91,
      summary: hasTeams
        ? "RBAC & workspace permissions for owners, admins, members, and guests."
        : "Role-based & attribute-based access control policy engine.",
      recommendedAction: "HOLD — Requires human authorization policy review.",
      whyRiskLevel:
        "Authorization bypasses (IDOR / privilege escalation) let authenticated users read or mutate restricted resources.",
      whatCouldGoWrong:
        "Default-allow fallbacks, missing ownership checks on delete/export routes, or stale role caches.",
      potentialConsequences: [
        "Privilege escalation from member to workspace admin",
        "Unauthorized export or deletion of sensitive projects",
      ],
      recommendedSecurityMeasures: [
        "Default-deny policy evaluation on every route",
        "Centralized permission matrix + IDOR test suite",
      ],
      codeSnippet: `export function canManageBilling(role: "OWNER" | "ADMIN" | "MEMBER"): boolean {
  // HUMAN GATE: Audit role hierarchy against org policy
  return role === "OWNER";
}`,
      testCases: [
        "denies MEMBER access to billing & member removal",
        "enforces default-deny on unknown action",
      ],
      status: "QUEUED_APPROVAL",
      progress: 0,
      testOutput: [],
    },
  ];
}

// ============================================================================
// UI HELPERS
// ============================================================================

function RiskBadge({ level }: { level: RiskLevel }) {
  const styles: Record<RiskLevel, string> = {
    LOW: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
    MEDIUM: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    HIGH: "bg-rose-500/10 text-rose-300 border-rose-500/30",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${styles[level]}`}
    >
      {level === "LOW" && <ShieldCheck className="h-3 w-3" />}
      {level === "MEDIUM" && <Shield className="h-3 w-3" />}
      {level === "HIGH" && <ShieldAlert className="h-3 w-3" />}
      {level} RISK
    </span>
  );
}

function PolicyTag({ policy }: { policy: AutonomyPolicy }) {
  const map: Record<AutonomyPolicy, { label: string; cls: string }> = {
    AUTO_BUILD: {
      label: "Auto-Build",
      cls: "bg-cyan-500/10 text-cyan-300 border-cyan-500/25",
    },
    GUARDRAILED: {
      label: "Guardrailed",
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

function StatusPill({ status }: { status: TaskStatus }) {
  const map: Record<TaskStatus, { label: string; cls: string }> = {
    PENDING: { label: "Pending", cls: "text-slate-400 bg-slate-800/80 border-slate-700" },
    QUEUED_APPROVAL: {
      label: "Awaiting Approval",
      cls: "text-rose-300 bg-rose-950/60 border-rose-500/30",
    },
    BUILDING: {
      label: "Generating Code",
      cls: "text-cyan-300 bg-cyan-950/60 border-cyan-500/30",
    },
    TESTING: {
      label: "Running Tests",
      cls: "text-indigo-300 bg-indigo-950/60 border-indigo-500/30",
    },
    COMPLETED: {
      label: "Completed",
      cls: "text-emerald-300 bg-emerald-950/60 border-emerald-500/30",
    },
    REJECTED: {
      label: "Rejected / Blocked",
      cls: "text-slate-400 bg-slate-900 border-slate-700 line-through",
    },
  };
  const cfg = map[status];
  return (
    <span className={`rounded border px-2 py-0.5 font-mono text-[10px] ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

// ============================================================================
// MAIN APPLICATION
// ============================================================================

export default function App() {
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [phase, setPhase] = useState<"IDLE" | "ANALYZING" | "READY">("READY");
  const [analysisStep, setAnalysisStep] = useState(0);
  const [analysisProgress, setAnalysisProgress] = useState(100);

  const [components, setComponents] = useState<ComponentTask[]>(() =>
    buildSimulatedComponents(DEFAULT_PROMPT)
  );
  const [selectedId, setSelectedId] = useState<string>("authentication");
  const [filterRisk, setFilterRisk] = useState<"ALL" | RiskLevel>("ALL");

  const [isDeveloping, setIsDeveloping] = useState(false);
  const [activePipelineId, setActivePipelineId] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(() => [
    {
      id: "init-1",
      timestamp: formatTime(),
      actor: "RISK_ENGINE",
      message: "Initial baseline loaded: 3 HIGH-risk tasks locked behind Human Gate.",
      level: "warn",
    },
  ]);

  // Phase 3 governance state: who is acting, which controls are acknowledged,
  // and the rationale that will be written to the audit ledger.
  const [actorRole, setActorRole] = useState<DemoActorRole>("security_reviewer");
  const [acknowledged, setAcknowledged] = useState<Record<string, string[]>>({});
  const [rationales, setRationales] = useState<Record<string, string>>({});
  const [gateBusy, setGateBusy] = useState<Record<string, boolean>>({});

  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);

  const pushLog = (
    actor: AuditLogEntry["actor"],
    message: string,
    level: AuditLogEntry["level"] = "info"
  ) => {
    setAuditLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: formatTime(),
        actor,
        message,
        level,
      },
      ...prev.slice(0, 29),
    ]);
  };

  // Derived metrics
  const metrics = useMemo(() => {
    const low = components.filter((c) => c.riskLevel === "LOW").length;
    const medium = components.filter((c) => c.riskLevel === "MEDIUM").length;
    const high = components.filter((c) => c.riskLevel === "HIGH").length;
    const completed = components.filter((c) => c.status === "COMPLETED").length;
    const pendingApproval = components.filter(
      (c) => c.status === "QUEUED_APPROVAL"
    ).length;

    const activeRiskItems = components.filter((c) => c.status !== "REJECTED");
    const avgScore =
      activeRiskItems.length > 0
        ? Math.round(
            activeRiskItems.reduce((acc, c) => acc + c.riskScore, 0) /
              activeRiskItems.length
          )
        : 0;

    return { low, medium, high, completed, pendingApproval, avgScore };
  }, [components]);

  const filteredComponents = useMemo(() => {
    if (filterRisk === "ALL") return components;
    return components.filter((c) => c.riskLevel === filterRisk);
  }, [components, filterRisk]);

  const highRiskApprovalQueue = useMemo(
    () => components.filter((c) => c.riskLevel === "HIGH"),
    [components]
  );

  const selectedComponent = useMemo(
    () => components.find((c) => c.id === selectedId) ?? components[0],
    [components, selectedId]
  );

  // Run simulated pipeline for a single component ID
  const runTaskSimulation = async (taskId: string) => {
    setActivePipelineId(taskId);

    // Stage 1: Building code
    setComponents((prev) =>
      prev.map((c) =>
        c.id === taskId ? { ...c, status: "BUILDING", progress: 35 } : c
      )
    );
    pushLog("AI_AGENT", `Generating TypeScript implementation for ${taskId}...`, "info");
    await new Promise((r) => setTimeout(r, 650));

    // Stage 2: Running simulated tests
    setComponents((prev) =>
      prev.map((c) =>
        c.id === taskId ? { ...c, status: "TESTING", progress: 75 } : c
      )
    );
    pushLog("AI_AGENT", `Running simulated verification suite for ${taskId}...`, "info");
    await new Promise((r) => setTimeout(r, 650));

    // Stage 3: Completed
    setComponents((prev) =>
      prev.map((c) => {
        if (c.id !== taskId) return c;
        return {
          ...c,
          status: "COMPLETED",
          progress: 100,
          testOutput: c.testCases.map((tc) => `PASS  ${tc}`),
        };
      })
    );
    pushLog("AI_AGENT", `Completed & verified ${taskId}.`, "success");
    setActivePipelineId(null);
  };

  // Sequential queue processor for approved/auto tasks
  const drainQueue = async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    setIsDeveloping(true);

    while (queueRef.current.length > 0) {
      const nextId = queueRef.current.shift();
      if (!nextId) break;
      await runTaskSimulation(nextId);
    }

    processingRef.current = false;
    setIsDeveloping(false);
  };

  // Step 2: Animated AI Analysis
  const handleAnalyzeProject = () => {
    if (phase === "ANALYZING") return;
    queueRef.current = [];
    processingRef.current = false;
    setIsDeveloping(false);
    setActivePipelineId(null);

    setPhase("ANALYZING");
    setAnalysisStep(0);
    setAnalysisProgress(15);
    pushLog("RISK_ENGINE", "Starting local requirement & risk simulation...", "info");
  };

  useEffect(() => {
    if (phase !== "ANALYZING") return;

    const timer = setTimeout(() => {
      if (analysisStep < ANALYSIS_STAGES.length - 1) {
        const nextStep = analysisStep + 1;
        setAnalysisStep(nextStep);
        setAnalysisProgress(Math.round(((nextStep + 1) / ANALYSIS_STAGES.length) * 100));
      } else {
        const nextComponents = buildSimulatedComponents(prompt);
        setComponents(nextComponents);
        setSelectedId("authentication");
        setPhase("READY");
        setAnalysisProgress(100);
        pushLog(
          "RISK_ENGINE",
          `Analysis complete: ${nextComponents.filter((c) => c.riskLevel === "LOW").length} LOW, ${nextComponents.filter((c) => c.riskLevel === "MEDIUM").length} MEDIUM, ${nextComponents.filter((c) => c.riskLevel === "HIGH").length} HIGH.`,
          "warn"
        );
      }
    }, 550);

    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, analysisStep, prompt]);

  // Step 4: Start automated development for LOW-risk tasks only
  const handleStartDevelopment = () => {
    const lowIds = components
      .filter((c) => c.riskLevel === "LOW" && c.status === "PENDING")
      .map((c) => c.id);

    const highHeld = components.filter(
      (c) => c.riskLevel === "HIGH" && c.status === "QUEUED_APPROVAL"
    ).length;

    if (highHeld > 0) {
      pushLog(
        "RISK_ENGINE",
        `Blocked ${highHeld} HIGH-risk task(s) from auto-build. Human approval required.`,
        "danger"
      );
    }

    if (lowIds.length === 0) {
      pushLog("AI_AGENT", "No pending LOW-risk tasks to auto-build.", "info");
      return;
    }

    for (const id of lowIds) {
      if (!queueRef.current.includes(id)) {
        queueRef.current.push(id);
      }
    }
    drainQueue();
  };

  // Step 5: Approve or Reject HIGH-risk task
  //
  // The gate is no longer simulated: the decision is POSTed to
  // /api/tasks/[id]/approve|reject, which enforces RBAC, requires an
  // acknowledged mitigation, and appends a hash-chained audit entry.
  const gateIdentity =
    REVIEWER_IDENTITIES.find((identity) => identity.role === actorRole) ??
    REVIEWER_IDENTITIES[0];

  const toggleMitigation = (taskId: string, mitigation: string) => {
    setAcknowledged((prev) => {
      const current = prev[taskId] ?? [];
      const next = current.includes(mitigation)
        ? current.filter((item) => item !== mitigation)
        : [...current, mitigation];
      return { ...prev, [taskId]: next };
    });
  };

  const submitGateDecision = async (id: string, decision: "approve" | "reject") => {
    const task = components.find((c) => c.id === id);
    if (!task || gateBusy[id]) return;

    const selectedMitigations = acknowledged[id] ?? [];
    if (decision === "approve" && selectedMitigations.length === 0) {
      pushLog(
        "HUMAN_REVIEWER",
        `Blocked before the API call: acknowledge at least one mitigation to approve "${task.name}".`,
        "danger"
      );
      return;
    }

    const rationale =
      (rationales[id] ?? DEFAULT_GATE_RATIONALE).trim() || DEFAULT_GATE_RATIONALE;

    setGateBusy((prev) => ({ ...prev, [id]: true }));
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(id)}/${decision}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-actor-email": gateIdentity.email,
          "x-actor-role": gateIdentity.role,
        },
        body: JSON.stringify({ selectedMitigations, rationale }),
      });

      const payload = (await response.json().catch(() => null)) as GateApiResponse | null;

      if (!response.ok) {
        const reason = payload?.error ?? "request failed";
        const code = payload?.code ? `${payload.code} · ` : "";
        pushLog(
          "HUMAN_REVIEWER",
          `Governance API denied ${decision} for "${task.name}" (HTTP ${response.status}, ${code}${reason})`,
          "danger"
        );
        return;
      }

      const entryHash = payload?.entry?.entryHash ?? "";
      const chainVerified = payload?.chain?.verified === true;
      pushLog(
        "HUMAN_REVIEWER",
        `${decision === "approve" ? "APPROVED" : "REJECTED"} "${task.name}" as ${
          gateIdentity.role
        } — audit #${payload?.entry?.id ?? "?"} · sha256 ${entryHash.slice(0, 12)}… · chain ${
          chainVerified ? "VERIFIED" : "BROKEN"
        }`,
        decision === "approve" ? "success" : "danger"
      );

      for (const warning of payload?.sideEffects?.warnings ?? []) {
        pushLog("RISK_ENGINE", warning, "warn");
      }

      if (decision === "approve") {
        setComponents((prev) =>
          prev.map((c) =>
            c.id === id
              ? { ...c, status: "BUILDING", progress: 20, approvedByHuman: true }
              : c
          )
        );
        setAcknowledged((prev) => ({ ...prev, [id]: [] }));
        queueRef.current.push(id);
        drainQueue();
      } else {
        queueRef.current = queueRef.current.filter((item) => item !== id);
        setComponents((prev) =>
          prev.map((c) =>
            c.id === id
              ? { ...c, status: "REJECTED", progress: 0, approvedByHuman: false }
              : c
          )
        );
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pushLog(
        "HUMAN_REVIEWER",
        `Governance API unreachable (${detail}) — "${task.name}" stays locked in the Human Gate.`,
        "danger"
      );
    } finally {
      setGateBusy((prev) => ({ ...prev, [id]: false }));
    }
  };

  const handleApproveTask = (id: string) => {
    void submitGateDecision(id, "approve");
  };

  const handleRejectTask = (id: string) => {
    void submitGateDecision(id, "reject");
  };

  // Export the real audit ledger for the demo project (JSON summary or CSV file).
  const handleExportAudit = async (format: "json" | "csv") => {
    const url = `/api/projects/demo-project/audit${format === "csv" ? "?format=csv" : ""}`;
    try {
      const response = await fetch(url, {
        headers: { "x-actor-email": gateIdentity.email, "x-actor-role": gateIdentity.role },
      });
      const text = await response.text();
      if (!response.ok) {
        pushLog(
          "HUMAN_REVIEWER",
          `Audit export denied (HTTP ${response.status}) as ${gateIdentity.role}.`,
          "danger"
        );
        return;
      }

      if (format === "csv") {
        const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.download = "demo-project-audit.csv";
        anchor.click();
        URL.revokeObjectURL(href);
        pushLog("HUMAN_REVIEWER", "Audit CSV exported from /api/projects/demo-project/audit.", "info");
        return;
      }

      const report = JSON.parse(text) as {
        entries?: unknown[];
        chain?: { verified?: boolean };
      };
      pushLog(
        "HUMAN_REVIEWER",
        `Audit ledger: ${report.entries?.length ?? 0} decision(s) · hash chain ${
          report.chain?.verified ? "VERIFIED" : "BROKEN / TAMPERED"
        }.`,
        report.chain?.verified ? "success" : "danger"
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pushLog("HUMAN_REVIEWER", `Audit export failed (${detail}).`, "danger");
    }
  };

  const handleResetDemo = () => {
    queueRef.current = [];
    processingRef.current = false;
    setIsDeveloping(false);
    setActivePipelineId(null);
    setAcknowledged({});
    setRationales({});
    setGateBusy({});
    setPrompt(DEFAULT_PROMPT);
    setComponents(buildSimulatedComponents(DEFAULT_PROMPT));
    setSelectedId("authentication");
    setFilterRisk("ALL");
    setPhase("READY");
    setAuditLogs([
      {
        id: `reset-${Date.now()}`,
        timestamp: formatTime(),
        actor: "RISK_ENGINE",
        message: "Demo reset to initial baseline.",
        level: "info",
      },
    ]);
  };

  return (
    <div className="min-h-screen bg-[#070b12] text-slate-100 selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Subtle Top Grid Glow */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.08),transparent_55%)]" />

      {/* Header */}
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
                <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                  MVP PROTOTYPE • SIMULATED LOCAL LOGIC
                </span>
              </div>
              <p className="text-xs text-slate-400">
                &ldquo;Let AI Build. Let Risk Decide.&rdquo; — Not a production platform or real security scanner.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleResetDemo}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Demo
            </button>
            <button
              onClick={handleStartDevelopment}
              disabled={isDeveloping || phase === "ANALYZING"}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.3)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {isDeveloping ? "Developing..." : "Start Development"}
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Step 1: Project Input */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
              Step 1 — Project Requirements Input
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Central Thesis: Autonomy scales inversely with risk
            </span>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={2}
              className="w-full flex-1 resize-none rounded-lg border border-slate-800 bg-[#0b111c] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-cyan-500/60 focus:ring-2 focus:ring-cyan-500/15"
              placeholder="Describe the software system you want AI to build..."
            />
            <button
              onClick={handleAnalyzeProject}
              disabled={phase === "ANALYZING"}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-5 py-2.5 text-sm font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
            >
              <Cpu className="h-4 w-4" />
              {phase === "ANALYZING" ? "Analyzing..." : "Analyze Project"}
            </button>
          </div>

          {/* Step 2: Animated AI Analysis Bar */}
          {phase === "ANALYZING" && (
            <div className="mt-4 rounded-lg border border-cyan-500/25 bg-cyan-950/20 p-3.5">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 font-mono text-cyan-300">
                  <Activity className="h-3.5 w-3.5 animate-pulse" />
                  {ANALYSIS_STAGES[analysisStep]}
                </span>
                <span className="font-mono text-cyan-400">{analysisProgress}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-cyan-400 transition-all duration-500"
                  style={{ width: `${analysisProgress}%` }}
                />
              </div>
            </div>
          )}
        </section>

        {/* Step 3: Metrics Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Project Risk Score
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold text-white">
                {metrics.avgScore}
              </span>
              <span className="text-xs text-slate-500">/ 100</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-amber-400 to-rose-500 transition-all duration-500"
                style={{ width: `${metrics.avgScore}%` }}
              />
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/20 bg-emerald-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-300/80">
              Low Risk (Auto)
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-300">
              {metrics.low}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">Eligible for auto-build</div>
          </div>

          <div className="rounded-xl border border-amber-500/20 bg-amber-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-amber-300/80">
              Medium Risk
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-amber-300">
              {metrics.medium}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">Guardrailed review</div>
          </div>

          <div className="rounded-xl border border-rose-500/20 bg-rose-950/15 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300/80">
              High Risk Gate
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-rose-300">
              {metrics.high}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {metrics.pendingApproval} awaiting human sign-off
            </div>
          </div>

          <div className="col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:col-span-1">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Completed
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-cyan-300">
              {metrics.completed}
              <span className="text-sm font-normal text-slate-500">
                /{components.length}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {activePipelineId ? `Active: ${activePipelineId}` : "Pipeline idle"}
            </div>
          </div>
        </section>

        {/* Main Workspace Grid: Risk Dashboard + Detailed Inspector */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Component List */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                Step 3 & 4 — Risk Classification & Development Pipeline
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 p-1">
                {(["ALL", "LOW", "MEDIUM", "HIGH"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setFilterRisk(tab)}
                    className={`rounded-md px-2.5 py-1 font-mono text-[11px] transition ${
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
              {filteredComponents.map((comp) => {
                const isSelected = selectedComponent?.id === comp.id;
                return (
                  <button
                    key={comp.id}
                    onClick={() => setSelectedId(comp.id)}
                    className={`w-full rounded-xl border p-4 text-left transition ${
                      isSelected
                        ? "border-cyan-500/50 bg-slate-900 shadow-[0_0_0_1px_rgba(34,211,238,0.2)]"
                        : "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900/80"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-white">{comp.name}</span>
                        <RiskBadge level={comp.riskLevel} />
                        <PolicyTag policy={comp.policy} />
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusPill status={comp.status} />
                        <ChevronRight
                          className={`h-4 w-4 transition ${
                            isSelected ? "text-cyan-400" : "text-slate-600"
                          }`}
                        />
                      </div>
                    </div>

                    <p className="mt-1.5 text-xs text-slate-400">{comp.summary}</p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span>Action: {comp.recommendedAction}</span>
                      <span className="font-mono">Score {comp.riskScore}/100</span>
                    </div>

                    {(comp.status === "BUILDING" ||
                      comp.status === "TESTING" ||
                      comp.status === "COMPLETED") && (
                      <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full transition-all duration-300 ${
                            comp.status === "COMPLETED"
                              ? "bg-emerald-400"
                              : "bg-cyan-400"
                          }`}
                          style={{ width: `${comp.progress}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detailed Inspection Panel */}
          <div className="lg:col-span-5">
            {selectedComponent && (
              <div className="sticky top-20 space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-white">
                        {selectedComponent.name}
                      </h2>
                      <RiskBadge level={selectedComponent.riskLevel} />
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {selectedComponent.summary}
                    </p>
                  </div>
                  <StatusPill status={selectedComponent.status} />
                </div>

                {/* 3 Mandatory Risk Explanations */}
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] font-semibold text-cyan-300">
                      <Info className="h-3.5 w-3.5" />
                      1. WHY THIS RISK LEVEL
                    </div>
                    <p className="leading-relaxed text-slate-300">
                      {selectedComponent.whyRiskLevel}
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] font-semibold text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      2. WHAT COULD GO WRONG
                    </div>
                    <p className="leading-relaxed text-slate-300">
                      {selectedComponent.whatCouldGoWrong}
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-[#0b111c] p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] font-semibold text-emerald-300">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      3. RECOMMENDED AI ACTION
                    </div>
                    <p className="leading-relaxed text-slate-300">
                      {selectedComponent.recommendedAction}
                    </p>
                  </div>
                </div>

                {/* Generated Code Preview */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                    <Code2 className="h-3.5 w-3.5 text-cyan-400" />
                    Simulated Output Snippet
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-cyan-200">
                    <code>{selectedComponent.codeSnippet}</code>
                  </pre>
                </div>

                {/* Simulated Test Runner */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                    Simulated Verification Tests
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#060910] p-3 font-mono text-[11px]">
                    {selectedComponent.testOutput.length > 0 ? (
                      selectedComponent.testOutput.map((line, i) => (
                        <div key={i} className="text-emerald-300">
                          {line}
                        </div>
                      ))
                    ) : (
                      <div className="text-slate-500">
                        {selectedComponent.riskLevel === "HIGH" &&
                        selectedComponent.status === "QUEUED_APPROVAL"
                          ? "Locked until Human Gate approval."
                          : "Awaiting pipeline execution..."}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Step 5: Human Approval Gate */}
        <section className="space-y-3 rounded-xl border border-rose-500/25 bg-rose-950/10 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-rose-400" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-rose-200">
                Step 5 — Human Approval Gate (High-Risk Components)
              </h2>
            </div>
            <span className="font-mono text-xs text-rose-300/80">
              AI is strictly barred from auto-merging these modules
            </span>
          </div>

          {/* Real governance wiring: identity selector + audit export */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-[#0b111c] px-3 py-2">
            <UserCheck className="h-3.5 w-3.5 text-slate-400" />
            <label htmlFor="actor-role" className="text-[11px] text-slate-400">
              Acting as
            </label>
            <select
              id="actor-role"
              value={actorRole}
              onChange={(e) => setActorRole(e.target.value as DemoActorRole)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 outline-none transition focus:border-cyan-500/60"
            >
              {REVIEWER_IDENTITIES.map((identity) => (
                <option key={identity.role} value={identity.role}>
                  {identity.label}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-slate-500">
              RBAC is enforced server-side by{" "}
              <span className="font-mono text-slate-400">/api/tasks/[id]/approve|reject</span>{" "}
              (developer → 403).
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <button
                onClick={() => handleExportAudit("json")}
                className="rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                Audit JSON
              </button>
              <button
                onClick={() => handleExportAudit("csv")}
                className="rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                Audit CSV
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {highRiskApprovalQueue.map((task) => (
              <div
                key={task.id}
                className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0b111c] p-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-white">{task.name}</h3>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Risk Score: {task.riskScore}/100
                      </p>
                    </div>
                    <StatusPill status={task.status} />
                  </div>

                  <p className="text-xs leading-relaxed text-slate-300">
                    {task.whyRiskLevel}
                  </p>

                  <div>
                    <div className="mb-1 font-mono text-[10px] uppercase text-rose-300">
                      Potential Consequences
                    </div>
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                      {task.potentialConsequences.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] uppercase text-emerald-300">
                      <span>Recommended Security Measures</span>
                      <span className="normal-case text-slate-500">acknowledge ≥ 1</span>
                    </div>
                    <ul className="space-y-0.5">
                      {task.recommendedSecurityMeasures.map((m, idx) => {
                        const checked = (acknowledged[task.id] ?? []).includes(m);
                        return (
                          <li key={idx}>
                            <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-800/50">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleMitigation(task.id, m)}
                                className="mt-0.5 h-3 w-3 shrink-0 accent-emerald-400"
                              />
                              <span>{m}</span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  <div>
                    <label
                      htmlFor={`rationale-${task.id}`}
                      className="mb-1 block font-mono text-[10px] uppercase text-slate-400"
                    >
                      Reviewer Rationale (written to the audit ledger)
                    </label>
                    <textarea
                      id={`rationale-${task.id}`}
                      rows={2}
                      value={rationales[task.id] ?? DEFAULT_GATE_RATIONALE}
                      onChange={(e) =>
                        setRationales((prev) => ({ ...prev, [task.id]: e.target.value }))
                      }
                      className="w-full resize-none rounded-md border border-slate-800 bg-[#0b111c] px-2 py-1 text-[11px] text-slate-200 outline-none transition focus:border-cyan-500/50"
                    />
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-slate-800/80 pt-3">
                  <button
                    onClick={() => handleApproveTask(task.id)}
                    disabled={
                      task.status === "COMPLETED" ||
                      task.status === "BUILDING" ||
                      task.status === "TESTING" ||
                      gateBusy[task.id] ||
                      (acknowledged[task.id] ?? []).length === 0
                    }
                    title={
                      (acknowledged[task.id] ?? []).length === 0
                        ? "Acknowledge at least one mitigation to enable approval"
                        : undefined
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-200 border border-emerald-500/40 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {gateBusy[task.id] ? "Recording…" : "Approve & Queue"}
                  </button>
                  <button
                    onClick={() => handleRejectTask(task.id)}
                    disabled={
                      task.status === "REJECTED" ||
                      task.status === "COMPLETED" ||
                      gateBusy[task.id]
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200 border border-rose-500/35 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
                <p className="mt-1.5 font-mono text-[10px] text-slate-500">
                  POST /api/tasks/{task.id}/approve|reject · sha256 chain
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Compact Autonomy Audit Log */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="font-mono text-xs font-medium uppercase tracking-wider text-slate-400">
              Live Autonomy Audit Trail
            </span>
            <span className="font-mono text-[11px] text-slate-500">
              Local Session Log
            </span>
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
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.2 text-[10px] text-cyan-300">
                    {entry.actor}
                  </span>
                  <span className={color}>{entry.message}</span>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}