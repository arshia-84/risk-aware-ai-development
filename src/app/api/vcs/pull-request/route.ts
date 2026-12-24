// POST /api/vcs/pull-request
//
// Creates (or policy-gates) a GitHub pull request via Octokit (`lib/vcs/github.ts`).
//
// Security invariants:
//   - HIGH-risk tasks NEVER trust client-sent approval status: the server
//     verifies the latest decision for `taskId` in the append-only audit ledger.
//   - Missing or placeholder `GITHUB_TOKEN` fails gracefully with an explicit,
//     clearly reported `GITHUB_TOKEN_MISSING` response (never silent).
//   - Never auto-merges PRs.

import { NextResponse } from "next/server";
import { z } from "zod";
import { createCodeGenerator } from "@lib/ai/codeGenerator";
import { getCachedTaskExecution } from "@lib/autonomy/artifactCache";
import { getLatestTaskDecision } from "@lib/governance/auditLookup";
import { findStoredTaskDetail } from "@lib/governance/demoCatalog";
import { getGovernanceRuntime } from "@lib/governance/runtime";
import { internalErrorResponse } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import type { RiskLevel } from "@lib/risk/types";
import {
  createTaskPullRequest,
  parseGitHubRepo,
  type ApprovalGateState,
  type TaskPrInput,
  type VcsResult,
  type VerificationState,
} from "@lib/vcs/github";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const fileSchema = z.object({
  path: z.string().min(1).max(200),
  content: z.string().min(1).max(128_000),
  kind: z.enum(["implementation", "test"]).optional(),
});

const pullRequestBodySchema = z.object({
  taskId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(240).optional(),
  prompt: z.string().trim().max(4_000).optional(),
  riskTier: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
  riskScore: z.number().min(0).max(100).optional(),
  whyRisky: z.string().max(2_000).optional(),
  whatCouldGoWrong: z.string().max(2_000).optional(),
  recommendedAction: z.string().max(2_000).optional(),
  blastRadius: z.string().max(1_000).optional(),
  recommendedMitigations: z.array(z.string().min(1).max(200)).max(32).optional(),
  selectedMitigations: z.array(z.string().min(1).max(200)).max(32).optional(),
  verificationStatus: z.enum(["PASS", "FAIL", "SKIPPED", "ERROR"]).optional(),
  files: z.array(fileSchema).max(20).optional(),
  owner: z.string().trim().min(1).max(100).optional(),
  repo: z.string().trim().min(1).max(240).optional(),
  baseBranch: z.string().trim().min(1).max(200).optional(),
  openBlockedDraftPr: z.boolean().optional(),
});

function verificationFromCache(value: string | undefined): VerificationState | undefined {
  if (value === "PASS" || value === "FAIL" || value === "SKIPPED" || value === "ERROR") return value;
  return undefined;
}

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, "vcs");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, status: "invalid_input", code: "INVALID_INPUT", message: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const parsed = pullRequestBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        status: "invalid_input",
        code: "INVALID_INPUT",
        message: "Invalid pull request request body.",
        issues: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
      },
      { status: 400 },
    );
  }

  try {
  const body = parsed.data;
  const runtime = await getGovernanceRuntime();
  const repoTask = await runtime.tasks.findTask(body.taskId).catch(() => null);
  const storedDetail = findStoredTaskDetail(body.taskId);
  const cachedExecution = getCachedTaskExecution(body.taskId);

  const title = repoTask?.title ?? storedDetail?.title ?? cachedExecution?.title ?? body.title ?? body.taskId;
  const projectId = repoTask?.projectId ?? storedDetail?.projectId ?? cachedExecution?.projectId ?? body.projectId ?? "demo-project";
  const riskTier: RiskLevel = repoTask?.riskLevel ?? storedDetail?.riskLevel ?? cachedExecution?.riskLevel ?? body.riskTier ?? "MEDIUM";
  const riskScore =
    typeof repoTask?.riskScore === "number"
      ? repoTask.riskScore
      : typeof storedDetail?.riskScore === "number"
        ? storedDetail.riskScore
        : typeof cachedExecution?.riskScore === "number"
          ? cachedExecution.riskScore
          : body.riskScore;

  // Server-side Human Approval Gate verification from the immutable audit ledger.
  let approvalStatus: ApprovalGateState | undefined;
  let approvalRationale: string | undefined;
  let auditEntryId: string | undefined;
  let auditEntryHash: string | undefined;
  let reviewerEmail: string | undefined;
  let selectedMitigations = [...(body.selectedMitigations ?? [])];

  if (riskTier === "HIGH") {
    const decision = await getLatestTaskDecision(runtime.ledger, body.taskId, projectId);
    if (decision.status === "APPROVED" && decision.entry) {
      approvalStatus = "APPROVED";
      approvalRationale = decision.entry.rationale;
      auditEntryId = decision.entry.id;
      auditEntryHash = decision.entry.entryHash;
      reviewerEmail = decision.entry.actorEmail;
      selectedMitigations = [...decision.entry.selectedMitigations];
    } else if (decision.status === "REJECTED" && decision.entry) {
      approvalStatus = "REJECTED";
      approvalRationale = decision.entry.rationale;
      auditEntryId = decision.entry.id;
      auditEntryHash = decision.entry.entryHash;
      reviewerEmail = decision.entry.actorEmail;
      selectedMitigations = [...decision.entry.selectedMitigations];
    } else {
      approvalStatus = "BLOCKED_APPROVAL";
    }
  }

  const recommendedMitigations =
    repoTask?.recommendedMitigations ?? storedDetail?.recommendedMitigations ?? body.recommendedMitigations ?? [];

  // Resolve generated files (from request, cached execution, or Phase 2 generator).
  let files = body.files ?? cachedExecution?.generatedCode?.files ?? [];
  const verificationStatus: VerificationState | undefined =
    body.verificationStatus ??
    verificationFromCache(cachedExecution?.verification?.status);

  const prInputBase: Omit<TaskPrInput, "files"> = {
    taskId: body.taskId,
    projectId,
    title,
    prompt: repoTask?.prompt ?? storedDetail?.prompt ?? body.prompt,
    riskTier,
    riskScore,
    whyRisky: storedDetail?.whyRisky ?? body.whyRisky,
    whatCouldGoWrong: storedDetail?.whatCouldGoWrong ?? body.whatCouldGoWrong,
    recommendedAction: storedDetail?.recommendedAction ?? body.recommendedAction,
    blastRadius: storedDetail?.blastRadius ?? body.blastRadius,
    recommendedMitigations,
    selectedMitigations,
    approvalStatus,
    approvalRationale,
    auditEntryId,
    auditEntryHash,
    reviewerEmail,
    verificationStatus,
    baseBranch: body.baseBranch,
  };

  const combinedOwnerRepo =
    body.owner?.trim() && body.repo?.trim() && !body.repo.includes("/")
      ? `${body.owner.trim()}/${body.repo.trim()}`
      : body.repo?.trim() || process.env.GITHUB_REPO?.trim() || "";
  const target = parseGitHubRepo(combinedOwnerRepo) ?? { owner: "", repo: "" };

  // For unapproved HIGH tasks when no repo was supplied yet, still enforce the gate cleanly!
  const needsGeneration =
    files.length === 0 &&
    !(riskTier === "HIGH" && approvalStatus !== "APPROVED" && !body.openBlockedDraftPr) &&
    !(riskTier === "HIGH" && approvalStatus === "REJECTED");

  if (needsGeneration) {
    try {
      const generated = await createCodeGenerator().generate({
        taskId: body.taskId,
        title,
        prompt: prInputBase.prompt ?? title,
        riskTier,
        selectedMitigations: selectedMitigations.length > 0 ? selectedMitigations : recommendedMitigations.slice(0, 1),
      });
      files = generated.files;
    } catch {
      // Fall back to a minimal deterministic stub file if LLM generation fails so VCS policy error surfaces honestly.
      files = [
        {
          path: `src/${body.taskId.replace(/[^a-zA-Z0-9_-]/g, "-")}.ts`,
          kind: "implementation",
          content: `// Task ${body.taskId}: ${title}\nexport const taskId = ${JSON.stringify(body.taskId)};\n`,
        },
      ];
    }
  }

  // If blocked by policy BEFORE GitHub target validation when repo wasn't supplied, still report policy clearly.
  let result: VcsResult;
  if (!target.owner && !target.repo && riskTier === "HIGH" && approvalStatus !== "APPROVED" && !body.openBlockedDraftPr) {
    result = await createTaskPullRequest(
      { ...prInputBase, files: files.length > 0 ? files : [{ path: "src/placeholder.ts", content: "// blocked\n" }] },
      { owner: "unconfigured", repo: "unconfigured", baseBranch: body.baseBranch },
      { openBlockedDraftPr: false },
    );
  } else {
    result = await createTaskPullRequest(
      { ...prInputBase, files },
      { ...target, baseBranch: body.baseBranch ?? target.baseBranch },
      { openBlockedDraftPr: body.openBlockedDraftPr },
    );
  }

  // If a real PR URL was created and Prisma is active, persist `prUrl` best-effort.
  if (result.ok && result.pr?.url && runtime.mode === "prisma") {
    const prismaClient = (runtime.tasks as unknown as { prismaClient?: { taskComponent: { update(args: unknown): Promise<unknown> } } }).prismaClient;
    await prismaClient?.taskComponent
      .update({ where: { id: body.taskId }, data: { prUrl: result.pr.url } })
      .catch(() => undefined);
  }

  const statusCode = result.ok
    ? 201
    : result.status === "invalid_input"
      ? 400
      : result.status === "blocked"
        ? 409
        : result.status === "github_error"
          ? 502
          : 200; // missing_token is an explicit, graceful domain response

  return NextResponse.json(result, { status: statusCode });
  } catch (error) {
    return internalErrorResponse("POST /api/vcs/pull-request", error);
  }
}
