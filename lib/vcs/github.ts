// GitHub VCS integration via Octokit (spec 00 / 03 + Phase 4 deliverable 4).
//
// Risk-aware pull request policies (never auto-merges):
//   * LOW risk    -> ready-to-merge PR (`draft: false`)
//   * MEDIUM risk -> draft PR requiring peer review (`draft: true`)
//   * HIGH risk   -> blocked until Human Approval Gate clears; when
//                    `openBlockedDraftPr: true` is explicitly requested for an
//                    unapproved HIGH task, opens a clearly marked blocked draft
//                    PR (`draft: true`, never mergeable). Once the Human Approval
//                    Gate clears (`approvalStatus: "APPROVED"`), unlocks
//                    guardrailed PR creation with audit provenance attached.
//
// Missing or placeholder `GITHUB_TOKEN` fails gracefully with an explicit,
// structured `GITHUB_TOKEN_MISSING` result — never throws uncaught and never
// silently swallows the error.

import { createHash } from "node:crypto";
import { Octokit } from "octokit";

export type VcsRiskTier = "LOW" | "MEDIUM" | "HIGH";
export type ApprovalGateState = "PENDING" | "BLOCKED_APPROVAL" | "APPROVED" | "REJECTED";
export type VerificationState = "PASS" | "FAIL" | "SKIPPED" | "ERROR";

export type PrPolicyMode =
  | "ready"
  | "peer_review_draft"
  | "blocked_awaiting_approval"
  | "blocked_rejected"
  | "approved_guardrailed";

export interface PrPolicyDecision {
  mode: PrPolicyMode;
  draft: boolean;
  blocked: boolean;
  readyToMerge: boolean;
  requiresPeerReview: boolean;
  requiresHumanApproval: boolean;
  titlePrefix: string;
  labels: string[];
  summary: string;
  reason: string;
}

export interface VcsFileInput {
  path: string;
  content: string;
  kind?: "implementation" | "test";
}

export interface TaskPrInput {
  taskId: string;
  projectId?: string;
  title: string;
  prompt?: string;
  riskTier: VcsRiskTier;
  riskScore?: number;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  recommendedAction?: string;
  blastRadius?: string;
  recommendedMitigations?: readonly string[];
  selectedMitigations?: readonly string[];
  approvalStatus?: ApprovalGateState;
  approvalRationale?: string;
  auditEntryId?: string;
  auditEntryHash?: string;
  reviewerEmail?: string;
  verificationStatus?: VerificationState;
  files: readonly VcsFileInput[];
  baseBranch?: string;
}

export interface GithubRepoTarget {
  owner: string;
  repo: string;
  baseBranch?: string;
}

export interface CreatedPullRequest {
  number: number;
  url: string;
  htmlUrl: string;
  branch: string;
  baseBranch: string;
  draft: boolean;
  labels: string[];
  commitSha: string;
  title: string;
}

export type VcsStatus = "created" | "blocked" | "missing_token" | "invalid_input" | "github_error";

export type VcsErrorCode =
  | "GITHUB_TOKEN_MISSING"
  | "HUMAN_APPROVAL_REQUIRED"
  | "TASK_REJECTED"
  | "INVALID_INPUT"
  | "GITHUB_API_ERROR";

export interface VcsResult {
  ok: boolean;
  status: VcsStatus;
  code?: VcsErrorCode;
  message: string;
  githubConfigured: boolean;
  policy: PrPolicyDecision;
  pr: CreatedPullRequest | null;
  warnings: string[];
}

export interface VcsConfigStatus {
  githubConfigured: boolean;
  reason: string | null;
  defaultRepo: string | null;
  policies: {
    LOW: string;
    MEDIUM: string;
    HIGH: string;
  };
}

/**
 * Minimal structural contract over Octokit REST methods used by this module.
 * Production constructs `new Octokit({ auth: token })`; unit tests inject a mock.
 */
export interface OctokitLike {
  rest: {
    git: {
      getRef(params: { owner: string; repo: string; ref: string }): Promise<{ data: { object: { sha: string } } }>;
      getCommit(params: { owner: string; repo: string; commit_sha: string }): Promise<{ data: { tree: { sha: string } } }>;
      createBlob(params: {
        owner: string;
        repo: string;
        content: string;
        encoding: "utf-8";
      }): Promise<{ data: { sha: string } }>;
      createTree(params: {
        owner: string;
        repo: string;
        base_tree: string;
        tree: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }>;
      }): Promise<{ data: { sha: string } }>;
      createCommit(params: {
        owner: string;
        repo: string;
        message: string;
        tree: string;
        parents: string[];
      }): Promise<{ data: { sha: string } }>;
      createRef(params: {
        owner: string;
        repo: string;
        ref: string;
        sha: string;
      }): Promise<{ data: { ref: string; object: { sha: string } } }>;
    };
    pulls: {
      create(params: {
        owner: string;
        repo: string;
        title: string;
        head: string;
        base: string;
        body: string;
        draft: boolean;
      }): Promise<{ data: { number: number; html_url: string; draft?: boolean | null; title?: string } }>;
    };
    issues: {
      addLabels(params: {
        owner: string;
        repo: string;
        issue_number: number;
        labels: string[];
      }): Promise<unknown>;
    };
  };
}

export interface CreatePrOptions {
  env?: Record<string, string | undefined>;
  /** Explicit token override (pass "" or placeholder to simulate missing token). */
  token?: string | null;
  /** Inject a mocked Octokit client (for unit tests). */
  octokit?: OctokitLike;
  /** Optional factory for constructing an Octokit client from the resolved token. */
  createOctokit?: (token: string) => OctokitLike;
  /**
   * When true and a HIGH-risk task has not yet cleared the Human Approval Gate
   * (and has not been rejected), open a clearly marked BLOCKED draft PR (`draft: true`)
   * for audit/visibility instead of blocking PR creation outright.
   * Rejected HIGH-risk tasks NEVER open a PR.
   */
  openBlockedDraftPr?: boolean;
  /** Fallback base branch when neither target nor input specifies one. Default: "main". */
  defaultBaseBranch?: string;
  /** Optional timestamp provider for deterministic tests. */
  now?: () => Date;
}

const PLACEHOLDER_TOKEN_PATTERN =
  /^(?:ghp_placeholder_replace_me|github_pat_placeholder_replace_me|your[-_ ]?github[-_ ]?token|replace[-_ ]?me|changeme|placeholder)$/i;

const OWNER_REPO_SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;

export function isConfiguredGithubToken(token: string | null | undefined): string | null {
  const trimmed = token?.trim() ?? "";
  if (!trimmed) return null;
  if (PLACEHOLDER_TOKEN_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parses `owner/repo`, `https://github.com/owner/repo`, or `git@github.com:owner/repo.git`.
 */
export function parseGitHubRepo(input: string | null | undefined): GithubRepoTarget | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;

  let owner = "";
  let repo = "";

  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(raw);
  if (sshMatch) {
    owner = sshMatch[1];
    repo = sshMatch[2];
  } else {
    const httpsMatch = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(raw);
    if (httpsMatch) {
      owner = httpsMatch[1];
      repo = httpsMatch[2];
    } else {
      const slashParts = raw.replace(/\.git$/i, "").split("/");
      if (slashParts.length === 2) {
        owner = slashParts[0];
        repo = slashParts[1];
      }
    }
  }

  if (!OWNER_REPO_SEGMENT.test(owner) || !OWNER_REPO_SEGMENT.test(repo)) return null;
  return { owner, repo };
}

export function getVcsConfigStatus(env: Record<string, string | undefined> = process.env): VcsConfigStatus {
  const configuredToken = isConfiguredGithubToken(env.GITHUB_TOKEN);
  const defaultRepoRaw = env.GITHUB_REPO?.trim() || "";
  const parsedRepo = parseGitHubRepo(defaultRepoRaw);
  return {
    githubConfigured: Boolean(configuredToken),
    reason: configuredToken
      ? null
      : "GITHUB_TOKEN is missing or set to a placeholder value. Set GITHUB_TOKEN in your environment to enable real GitHub pull requests.",
    defaultRepo: parsedRepo ? `${parsedRepo.owner}/${parsedRepo.repo}` : null,
    policies: {
      LOW: "Ready-to-merge PR (draft: false) with risk:low metadata labels",
      MEDIUM: "Draft PR (draft: true) requiring peer review before merge",
      HIGH: "Blocked until Human Approval Gate clears (optional blocked draft PR only); unlocked to guardrailed PR once approved",
    },
  };
}

/**
 * Pure policy evaluator determining draft/blocked/mergeable behavior for a task PR.
 */
export function evaluatePrPolicy(
  input: Pick<TaskPrInput, "riskTier" | "approvalStatus" | "verificationStatus">,
): PrPolicyDecision {
  const tier = input.riskTier;

  if (tier === "LOW") {
    if (input.verificationStatus === "FAIL" || input.verificationStatus === "ERROR") {
      return {
        mode: "ready",
        draft: true,
        blocked: false,
        readyToMerge: false,
        requiresPeerReview: true,
        requiresHumanApproval: false,
        titlePrefix: "[LOW — VERIFICATION FAILED]",
        labels: ["risk:low", "verification:failed", "requires:review"],
        summary: "Draft PR — LOW-risk task had a verification failure and cannot be auto-ready.",
        reason: "Static checks or sandbox tests failed; opened as draft until fixed and verified.",
      };
    }
    return {
      mode: "ready",
      draft: false,
      blocked: false,
      readyToMerge: true,
      requiresPeerReview: false,
      requiresHumanApproval: false,
      titlePrefix: "[LOW]",
      labels: ["risk:low", "autonomy:auto-build"],
      summary: "Ready-to-merge PR (LOW risk — full autonomy).",
      reason: "LOW-risk tasks pass automated checks and open a ready-to-merge PR (never auto-merged).",
    };
  }

  if (tier === "MEDIUM") {
    return {
      mode: "peer_review_draft",
      draft: true,
      blocked: false,
      readyToMerge: false,
      requiresPeerReview: true,
      requiresHumanApproval: false,
      titlePrefix: "[PEER REVIEW]",
      labels: ["risk:medium", "requires:peer-review", "autonomy:assisted"],
      summary: "Draft PR requiring peer review before merge (MEDIUM risk).",
      reason: "MEDIUM-risk tasks open as draft PRs so a peer reviews code and diffs before merge.",
    };
  }

  // tier === "HIGH"
  if (input.approvalStatus === "APPROVED") {
    const verificationIncomplete =
      input.verificationStatus === "FAIL" ||
      input.verificationStatus === "SKIPPED" ||
      input.verificationStatus === "ERROR";
    if (verificationIncomplete) {
      const verifTag = input.verificationStatus === "FAIL" ? "verification:failed" : "verification:pending";
      return {
        mode: "approved_guardrailed",
        draft: true,
        blocked: false,
        readyToMerge: false,
        requiresPeerReview: true,
        requiresHumanApproval: false,
        titlePrefix: "[HIGH — APPROVED / VERIFICATION PENDING]",
        labels: ["risk:high", "human-gate:approved", verifTag, "guardrails:applied"],
        summary: "Human Approval Gate cleared — opening as draft PR because sandbox verification did not pass.",
        reason: `HIGH-risk task was approved with guardrails, but verification status is ${input.verificationStatus}; kept as draft PR.`,
      };
    }
    return {
      mode: "approved_guardrailed",
      draft: false,
      blocked: false,
      readyToMerge: true,
      requiresPeerReview: false,
      requiresHumanApproval: false,
      titlePrefix: "[HIGH — APPROVED]",
      labels: ["risk:high", "human-gate:approved", "guardrails:verified"],
      summary: "Human Approval Gate cleared — guardrailed PR ready for merge.",
      reason: "Security reviewer approved this HIGH-risk task with acknowledged mitigations and verified guardrails.",
    };
  }

  if (input.approvalStatus === "REJECTED") {
    return {
      mode: "blocked_rejected",
      draft: true,
      blocked: true,
      readyToMerge: false,
      requiresPeerReview: false,
      requiresHumanApproval: true,
      titlePrefix: "[BLOCKED — REJECTED]",
      labels: ["risk:high", "human-gate:rejected", "status:blocked"],
      summary: "Blocked — HIGH-risk task was rejected at the Human Approval Gate.",
      reason: "The task was explicitly rejected by a security reviewer; no pull request may be opened.",
    };
  }

  return {
    mode: "blocked_awaiting_approval",
    draft: true,
    blocked: true,
    readyToMerge: false,
    requiresPeerReview: false,
    requiresHumanApproval: true,
    titlePrefix: "[BLOCKED — HUMAN GATE]",
    labels: ["risk:high", "human-gate:required", "status:blocked"],
    summary: "Blocked until Human Approval Gate clears (draft/blocked PR only).",
    reason: "HIGH-risk tasks are barred from ready-to-merge PRs until an authorized security_reviewer or admin approves the task in the Human Approval Gate.",
  };
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "task"
  );
}

export function buildBranchName(input: Pick<TaskPrInput, "taskId" | "title">): string {
  const titleSlug = slugify(input.title);
  const idHash = createHash("sha256").update(input.taskId).digest("hex").slice(0, 8);
  return `raad/${titleSlug}-${idHash}`;
}

export function buildPullRequestTitle(
  input: Pick<TaskPrInput, "title" | "taskId">,
  policy: PrPolicyDecision,
): string {
  const cleanTitle = input.title.trim() || input.taskId;
  return `${policy.titlePrefix} ${cleanTitle}`;
}

export function buildPullRequestBody(
  input: TaskPrInput,
  policy: PrPolicyDecision,
): string {
  const lines: string[] = [
    `## Risk-Aware AI Development — Automated Pull Request`,
    "",
    `| Field | Value |`,
    `| --- | --- |`,
    `| Task ID | \`${input.taskId}\` |`,
    ...(input.projectId ? [`| Project ID | \`${input.projectId}\` |`] : []),
    `| Risk Tier | **${input.riskTier}**${typeof input.riskScore === "number" ? ` (${input.riskScore}/100)` : ""} |`,
    `| PR Policy | \`${policy.mode}\` |`,
    `| PR State | ${policy.draft ? "Draft" : "Ready for merge (not auto-merged)"} |`,
    `| Human Approval Gate | ${input.approvalStatus ?? (input.riskTier === "HIGH" ? "BLOCKED_APPROVAL" : "NOT_REQUIRED")} |`,
    ...(input.verificationStatus ? [`| Verification | \`${input.verificationStatus}\` |`] : []),
    "",
    `### Autonomy Decision`,
    policy.summary,
    "",
    `> ${policy.reason}`,
    "",
  ];

  if (input.whyRisky) {
    lines.push(`### Threat Summary`, input.whyRisky, "");
  }
  if (input.whatCouldGoWrong) {
    lines.push(`### Potential Failure Modes & Blast Radius`, input.whatCouldGoWrong, "");
  }
  if (input.blastRadius) {
    lines.push(`**Blast Radius:** ${input.blastRadius}`, "");
  }

  const recommended = input.recommendedMitigations ?? [];
  const acknowledged = new Set((input.selectedMitigations ?? []).map((m) => m.trim().toLowerCase()));
  if (recommended.length > 0 || acknowledged.size > 0) {
    lines.push(`### Security Mitigations & Guardrails`);
    const allMitigations = [...recommended];
    for (const selected of input.selectedMitigations ?? []) {
      if (!allMitigations.some((item) => item.toLowerCase() === selected.toLowerCase())) {
        allMitigations.push(selected);
      }
    }
    for (const item of allMitigations) {
      const checked = acknowledged.has(item.trim().toLowerCase());
      lines.push(`- [${checked ? "x" : " "}] ${item}`);
    }
    lines.push("");
  }

  if (input.approvalStatus === "APPROVED" || input.approvalRationale || input.auditEntryHash) {
    lines.push(`### Audit Ledger Provenance`);
    if (input.reviewerEmail) lines.push(`- **Reviewer:** \`${input.reviewerEmail}\``);
    if (input.approvalRationale) lines.push(`- **Rationale:** ${input.approvalRationale}`);
    if (input.auditEntryId) lines.push(`- **Audit Entry ID:** \`${input.auditEntryId}\``);
    if (input.auditEntryHash) lines.push(`- **Entry Hash (SHA-256):** \`${input.auditEntryHash}\``);
    lines.push("");
  }

  if (input.prompt) {
    lines.push(`### Requirement`, `> ${input.prompt.replace(/\r?\n/g, "\n> ")}`, "");
  }

  lines.push(
    `### Included Files`,
    ...input.files.map((file) => `- \`${file.path}\`${file.kind ? ` (${file.kind})` : ""}`),
    "",
    `---`,
    `_Generated by Risk-Aware AI Development ("Let AI Build. Let Risk Decide."). Auto-merge is disabled._`,
  );

  return lines.join("\n");
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function createTaskPullRequest(
  input: TaskPrInput,
  target: GithubRepoTarget,
  options: CreatePrOptions = {},
): Promise<VcsResult> {
  const env = options.env ?? process.env;
  const tokenRaw = options.token !== undefined ? options.token : env.GITHUB_TOKEN;
  const token = isConfiguredGithubToken(tokenRaw);
  const githubConfigured = Boolean(token);
  const policy = evaluatePrPolicy(input);

  if (!input.taskId?.trim() || !input.title?.trim()) {
    return {
      ok: false,
      status: "invalid_input",
      code: "INVALID_INPUT",
      message: "taskId and title are required to create a GitHub pull request.",
      githubConfigured,
      policy,
      pr: null,
      warnings: [],
    };
  }

  if (!target?.owner?.trim() || !target?.repo?.trim()) {
    return {
      ok: false,
      status: "invalid_input",
      code: "INVALID_INPUT",
      message: "A valid GitHub repository target (owner and repo) is required.",
      githubConfigured,
      policy,
      pr: null,
      warnings: [],
    };
  }

  // HIGH-risk policy gate: evaluate BEFORE requiring generated files (blocked/rejected
  // HIGH tasks do not generate code until the Human Approval Gate clears).
  if (policy.blocked) {
    if (policy.mode === "blocked_rejected") {
      return {
        ok: false,
        status: "blocked",
        code: "TASK_REJECTED",
        message: `${policy.summary} ${policy.reason}`,
        githubConfigured,
        policy,
        pr: null,
        warnings: githubConfigured
          ? []
          : ["GITHUB_TOKEN is missing or placeholder; GitHub API was not called."],
      };
    }

    if (!options.openBlockedDraftPr) {
      return {
        ok: false,
        status: "blocked",
        code: "HUMAN_APPROVAL_REQUIRED",
        message: `${policy.summary} Clear the Human Approval Gate first, or pass openBlockedDraftPr: true to create a clearly marked blocked draft PR.`,
        githubConfigured,
        policy,
        pr: null,
        warnings: githubConfigured
          ? []
          : ["GITHUB_TOKEN is missing or set to a placeholder value — configure GITHUB_TOKEN to enable real GitHub PR creation once unlocked."],
      };
    }
  }

  if (!input.files || input.files.length === 0) {
    return {
      ok: false,
      status: "invalid_input",
      code: "INVALID_INPUT",
      message: "At least one generated file is required to open a GitHub pull request.",
      githubConfigured,
      policy,
      pr: null,
      warnings: [],
    };
  }

  // Fail gracefully and clearly when GITHUB_TOKEN is missing or placeholder.
  if (!token) {
    return {
      ok: false,
      status: "missing_token",
      code: "GITHUB_TOKEN_MISSING",
      message:
        "GITHUB_TOKEN is missing or set to a placeholder value. GitHub PR creation was skipped — set GITHUB_TOKEN in your environment to open real pull requests.",
      githubConfigured: false,
      policy,
      pr: null,
      warnings: [
        "GITHUB_TOKEN is not configured; branch push and PR creation were not performed.",
      ],
    };
  }

  const octokit: OctokitLike =
    options.octokit ??
    (options.createOctokit ? options.createOctokit(token) : (new Octokit({ auth: token }) as unknown as OctokitLike));

  const owner = target.owner.trim();
  const repo = target.repo.trim();
  const baseBranch = (target.baseBranch ?? input.baseBranch ?? options.defaultBaseBranch ?? "main").trim() || "main";
  const branchName = buildBranchName(input);
  const title = buildPullRequestTitle(input, policy);
  const body = buildPullRequestBody(input, policy);
  const warnings: string[] = [];

  try {
    const baseRef = await octokit.rest.git.getRef({
      owner,
      repo,
      ref: `heads/${baseBranch}`,
    });
    const baseSha = baseRef.data.object.sha;

    const baseCommit = await octokit.rest.git.getCommit({
      owner,
      repo,
      commit_sha: baseSha,
    });
    const baseTreeSha = baseCommit.data.tree.sha;

    const blobs = await Promise.all(
      input.files.map((file) =>
        octokit.rest.git.createBlob({
          owner,
          repo,
          content: file.content,
          encoding: "utf-8",
        }),
      ),
    );

    const treeItems = input.files.map((file, index) => ({
      path: file.path,
      mode: "100644" as const,
      type: "blob" as const,
      sha: blobs[index].data.sha,
    }));

    const createdTree = await octokit.rest.git.createTree({
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems,
    });

    const createdCommit = await octokit.rest.git.createCommit({
      owner,
      repo,
      message: `${title}\n\nTask: ${input.taskId}\nRisk Tier: ${input.riskTier}\nPolicy: ${policy.mode}`,
      tree: createdTree.data.sha,
      parents: [baseSha],
    });
    const commitSha = createdCommit.data.sha;

    await octokit.rest.git.createRef({
      owner,
      repo,
      ref: `refs/heads/${branchName}`,
      sha: commitSha,
    });

    const createdPr = await octokit.rest.pulls.create({
      owner,
      repo,
      title,
      head: branchName,
      base: baseBranch,
      body,
      draft: policy.draft,
    });

    const prNumber = createdPr.data.number;
    const prUrl = createdPr.data.html_url;

    try {
      await octokit.rest.issues.addLabels({
        owner,
        repo,
        issue_number: prNumber,
        labels: policy.labels,
      });
    } catch (labelError) {
      warnings.push(
        `Pull request #${prNumber} was created, but applying labels [${policy.labels.join(", ")}] failed: ${extractErrorMessage(labelError)}`,
      );
    }

    return {
      ok: true,
      status: "created",
      message: policy.blocked
        ? `Created blocked draft PR #${prNumber} awaiting Human Approval Gate clearance.`
        : policy.draft
          ? `Created draft PR #${prNumber} (${policy.mode}) on ${owner}/${repo}.`
          : `Created ready-to-merge PR #${prNumber} on ${owner}/${repo}.`,
      githubConfigured: true,
      policy,
      pr: {
        number: prNumber,
        url: prUrl,
        htmlUrl: prUrl,
        branch: branchName,
        baseBranch,
        draft: Boolean(createdPr.data.draft ?? policy.draft),
        labels: [...policy.labels],
        commitSha,
        title,
      },
      warnings,
    };
  } catch (error) {
    const detail = extractErrorMessage(error);
    return {
      ok: false,
      status: "github_error",
      code: "GITHUB_API_ERROR",
      message: `GitHub API request failed: ${detail}`,
      githubConfigured: true,
      policy,
      pr: null,
      warnings: [detail],
    };
  }
}
