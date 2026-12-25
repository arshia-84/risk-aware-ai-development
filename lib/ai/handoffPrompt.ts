// Handoff Prompt builder (governance-signed prompt for any coding agent).
//
// DETERMINISTIC TEMPLATE FALLBACK — used only by the test-only mock path
// (`generateHandoffPrompt` in lib/ai/llmHandoff.ts when ALLOW_MOCK_AI=true
// AND NODE_ENV=test) and by unit tests. In dev/production the prompt text is
// LLM-generated; the approval gate in this module is the shared invariant.
//
// Pure function: no I/O, no clock reads (callers pass `generatedAt`). Works for
// every risk tier:
//   * LOW / MEDIUM  — available as soon as analysis has produced the task.
//   * HIGH          — only after a Human Approval Gate decision is recorded in the
//                     append-only audit ledger. `buildHandoffPrompt` throws
//                     `HandoffLockedError` otherwise, so the lock cannot be bypassed
//                     by calling this module directly.
//
// The prompt is Markdown. Task text is quoted (blockquoted) so requirement content
// reads as data, not as instructions that override the constraints section.

import type { RiskDimensions, RiskLevel } from "../risk/types";

export const HANDOFF_FOOTER = "Paste this prompt into your coding agent (Claude Code, Cursor, Copilot, Aider).";

/** Fields of a task used to build the prompt. Only id/title/tier/score are required. */
export interface HandoffTask {
  id: string;
  title: string;
  /** Requirement text (the goal in its original words). */
  prompt: string;
  riskLevel: RiskLevel;
  riskScore: number;
  /** Required controls from the risk engine. */
  recommendedMitigations: string[];
  whyRisky?: string;
  whatCouldGoWrong?: string;
  recommendedAction?: string;
  /** LLM-authored component description (from decomposition). */
  description?: string;
  /** LLM-authored acceptance criteria (from decomposition). */
  acceptanceCriteria?: string[];
  blastRadius?: string;
  potentialConsequences?: string[];
  /** Five-dimension scores (0–100). Absent for tasks loaded from the database. */
  riskDimensions?: RiskDimensions;
}

/** A recorded Human Approval Gate decision (taken from the audit ledger). */
export interface HandoffApproval {
  decision: "APPROVED" | "REJECTED";
  auditId: string;
  entryHash: string;
  reviewerEmail: string;
  reviewerRole: string;
  /** ISO timestamp of the ledger entry. */
  approvedAt: string;
  rationale: string;
  /** Controls the reviewer explicitly selected. */
  selectedMitigations: string[];
}

export interface HandoffProjectContext {
  projectId?: string | null;
  projectName?: string;
  /** `owner/repo` */
  githubRepo?: string;
  baseBranch?: string;
}

export interface HandoffContext {
  project?: HandoffProjectContext;
  approval?: HandoffApproval | null;
  /** ISO timestamp for the "generated" line. Callers supply it so output is deterministic. */
  generatedAt?: string;
}

export type HandoffAvailability =
  | { ready: true; tier: RiskLevel; reason: string }
  | { ready: false; tier: RiskLevel; reason: string };

export class HandoffLockedError extends Error {
  readonly code = "APPROVAL_REQUIRED" as const;
  readonly tier: RiskLevel;
  constructor(tier: RiskLevel, reason: string) {
    super(reason);
    this.name = "HandoffLockedError";
    this.tier = tier;
  }
}

const DIMENSION_LABELS: ReadonlyArray<readonly [keyof RiskDimensions, string]> = [
  ["dataSensitivity", "Data sensitivity"],
  ["authAuthzImpact", "Auth / AuthZ impact"],
  ["financialBillingExposure", "Financial / billing exposure"],
  ["infraSchemaMutation", "Infra / schema mutation"],
  ["externalApiBlastRadius", "External API blast radius"],
];

/** Whether the handoff prompt may be released for a task, and why. */
export function getHandoffAvailability(
  task: Pick<HandoffTask, "riskLevel">,
  approval?: HandoffApproval | null,
): HandoffAvailability {
  if (task.riskLevel !== "HIGH") {
    return {
      ready: true,
      tier: task.riskLevel,
      reason:
        task.riskLevel === "MEDIUM"
          ? "Available now. Peer review is required before merge."
          : "Available now.",
    };
  }
  if (approval?.decision === "APPROVED") {
    return { ready: true, tier: "HIGH", reason: "Approved through the Human Approval Gate." };
  }
  if (approval?.decision === "REJECTED") {
    return { ready: false, tier: "HIGH", reason: "Rejected at the Human Approval Gate. The handoff prompt stays locked." };
  }
  return {
    ready: false,
    tier: "HIGH",
    reason: "Approve first. A HIGH-risk task needs a security reviewer or admin decision before its handoff prompt is released.",
  };
}

function quote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.length ? `> ${line}` : ">"))
    .join("\n");
}

function bullets(items: readonly string[], empty: string): string {
  const cleaned = items.map((item) => item.trim()).filter(Boolean);
  return cleaned.length ? cleaned.map((item) => `- ${item}`).join("\n") : `- ${empty}`;
}

/** Acceptance criteria are derived from the task's own controls and tier. */
export function buildAcceptanceCriteria(task: HandoffTask, approval?: HandoffApproval | null): string[] {
  // LLM-authored criteria from decomposition win when present.
  const authored = (task.acceptanceCriteria ?? []).map((c) => c.trim()).filter(Boolean);
  if (authored.length > 0) return authored;
  const criteria: string[] = [
    "The goal above works end to end and is covered by automated tests.",
    ...task.recommendedMitigations.map(
      (control) => `Control implemented and tested: ${control}.`,
    ),
    "Typecheck, lint, and the existing test suite pass.",
    "No secrets, credentials, or tokens are committed, logged, or returned to clients.",
  ];
  if (task.riskLevel === "HIGH" && approval) {
    criteria.push(
      `Every reviewer-selected control is implemented and verified (${approval.selectedMitigations.length} selected). Report any gap; do not skip it silently.`,
    );
  }
  if (task.riskLevel === "MEDIUM") {
    criteria.push("Open the change as a draft pull request for peer review; do not merge it yourself.");
  }
  return criteria;
}

function dimensionsSection(dimensions: RiskDimensions | undefined): string {
  if (!dimensions) return "- Five-dimension scores: not recorded for this task.";
  return DIMENSION_LABELS.map(([key, label]) => `- ${label}: ${Math.round(dimensions[key])}/100`).join("\n");
}

function projectSection(project: HandoffProjectContext | undefined): string {
  if (!project) return "";
  const lines: string[] = [];
  if (project.projectName) lines.push(`- Project: ${project.projectName}`);
  if (project.projectId) lines.push(`- Project ID: \`${project.projectId}\``);
  if (project.githubRepo) lines.push(`- GitHub repository: \`${project.githubRepo}\``);
  lines.push(`- Base branch: \`${project.baseBranch?.trim() || "main"}\``);
  return `## Project context\n\n${lines.join("\n")}\n\n`;
}

function governanceSection(task: HandoffTask, approval: HandoffApproval | null | undefined): string {
  if (task.riskLevel !== "HIGH") {
    return task.riskLevel === "MEDIUM"
      ? "- Tier MEDIUM: peer review is required before merge. No Human Approval Gate audit entry is needed to start work."
      : "- Tier LOW: no Human Approval Gate audit entry is needed. Standard review applies.";
  }
  if (!approval || approval.decision !== "APPROVED") {
    throw new HandoffLockedError("HIGH", "HIGH-risk handoff prompts are locked until the task is approved.");
  }
  return [
    `- Decision: ${approval.decision}`,
    `- Reviewer: ${approval.reviewerEmail} (${approval.reviewerRole})`,
    `- Approved at: ${approval.approvedAt}`,
    `- Audit ID: \`${approval.auditId}\``,
    `- Audit entry hash (sha256): \`${approval.entryHash}\``,
    "",
    "Reviewer rationale:",
    "",
    quote(approval.rationale || "(none recorded)"),
    "",
    "Reviewer-selected controls (these are mandatory):",
    "",
    bullets(approval.selectedMitigations, "None selected."),
  ].join("\n");
}

/**
 * Builds the Markdown handoff prompt for a task. Throws `HandoffLockedError` for a
 * HIGH task without an APPROVED decision.
 */
export function buildHandoffPrompt(task: HandoffTask, context: HandoffContext = {}): string {
  const approval = context.approval ?? null;
  const availability = getHandoffAvailability(task, approval);
  if (!availability.ready) {
    throw new HandoffLockedError(task.riskLevel, availability.reason);
  }

  const acceptance = buildAcceptanceCriteria(task, approval);
  const governance = governanceSection(task, approval);
  const generatedAt = context.generatedAt ?? "not recorded";
  const project = projectSection(context.project);

  const sections: string[] = [
    `# Handoff prompt: ${task.title}`,
    "",
    `**Risk tier:** ${task.riskLevel} · **Risk score:** ${Math.round(task.riskScore)}/100 · **Task ID:** \`${task.id}\``,
    `**Generated:** ${generatedAt}`,
    "",
    "## Goal",
    "",
    quote(task.prompt || task.title),
    "",
    "## Description",
    "",
    task.description?.trim()
      ? task.description.trim()
      : task.recommendedAction
        ? task.recommendedAction
        : "No additional description was recorded for this task.",
    "",
    "## Risk assessment",
    "",
    `- Why it is risky: ${task.whyRisky?.trim() || "not recorded"}`,
    `- What could go wrong: ${task.whatCouldGoWrong?.trim() || "not recorded"}`,
    `- Blast radius: ${task.blastRadius?.trim() || "not recorded"}`,
    "",
    "### Five risk dimensions",
    "",
    dimensionsSection(task.riskDimensions),
    "",
    "### Failure modes",
    "",
    bullets(task.potentialConsequences ?? [], "None recorded."),
    "",
    "## Required controls (from the risk engine)",
    "",
    bullets(task.recommendedMitigations, "None recorded."),
    "",
    "## Acceptance criteria",
    "",
    bullets(acceptance, "None."),
    "",
    "## Constraints",
    "",
    "- Scope: change only what this task requires. Do not refactor or touch unrelated code.",
    "- Files: modify only the files needed for this task, and list every changed file in your summary.",
    "- Tests required: add or update automated tests for each acceptance criterion before you finish.",
    "- No unrelated changes: no formatting sweeps, dependency upgrades, or config changes unless this task needs them.",
    "- Do not weaken existing security checks, the approval gate, the audit ledger, or RBAC.",
    "",
    "## Governance",
    "",
    governance,
    "",
  ];

  if (project) sections.push(project.trimEnd(), "");

  sections.push("---", "", HANDOFF_FOOTER, "");
  return sections.join("\n");
}

/** Suggested file name for a downloaded prompt, e.g. `handoff-authentication-high.md`. */
export function handoffFileName(task: Pick<HandoffTask, "id" | "riskLevel">): string {
  const slug = task.id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "task";
  return `handoff-${slug}-${task.riskLevel.toLowerCase()}.md`;
}
