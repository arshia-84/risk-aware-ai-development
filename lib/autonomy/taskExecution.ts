// Server-side single-task autonomy execution service (Phase 4).
//
// Connects the Phase 2 autonomy pipeline (router, code generator, Tree-sitter
// static checker, Docker sandbox runner, unified diff) with the Phase 3
// hash-chained audit ledger and analyzed task registry.
//
// Security invariant:
//   - HIGH-risk tasks NEVER bypass the Human Approval Gate. The gate status is
//     always verified server-side against the append-only audit ledger, never
//     trusted from the client request body.

import { createReviewableDiff } from "./diff";
import { cacheTaskExecution, type CachedTaskExecution } from "./artifactCache";
import { routeAutonomy } from "./router";
import type { AutonomyState, PipelineEvent } from "./types";
import { createCodeGenerator } from "../ai/codeGenerator";
import { getLatestTaskDecision } from "../governance/auditLookup";
import { findStoredTaskDetail } from "../governance/demoCatalog";
import type { GovernanceRuntime } from "../governance/runtime";
import type { RiskLevel } from "../risk/types";
import { createSandboxRunner } from "../sandbox/runner";
import { createStaticChecker } from "../sandbox/staticCheck";
import { combineVerification } from "../sandbox/types";

export { cacheTaskExecution, clearCachedTaskExecutions, getCachedTaskExecution } from "./artifactCache";

export interface TaskExecutionInput {
  taskId: string;
  projectId?: string;
  title?: string;
  prompt?: string;
  riskTier?: RiskLevel;
  riskScore?: number;
  whyRisky?: string;
  whatCouldGoWrong?: string;
  recommendedAction?: string;
  recommendedMitigations?: string[];
  selectedMitigations?: string[];
  baseFiles?: Record<string, string>;
}

export type TaskExecutionResponse = CachedTaskExecution;

export async function executeTaskWithGovernance(
  input: TaskExecutionInput,
  runtime: GovernanceRuntime,
  options: { forceFallbackGenerator?: boolean } = {},
): Promise<TaskExecutionResponse> {
  const now = () => new Date().toISOString();
  const events: PipelineEvent[] = [];
  const emit = (type: PipelineEvent["type"], message: string) => {
    events.push({ type, message, at: now() });
  };

  // Prefer trusted server-side task metadata (DB or registered analyzed task) over client input.
  const repoTask = await runtime.tasks.findTask(input.taskId).catch(() => null);
  const storedDetail = findStoredTaskDetail(input.taskId);

  const title = repoTask?.title ?? storedDetail?.title ?? input.title ?? input.taskId;
  const projectId = repoTask?.projectId ?? storedDetail?.projectId ?? input.projectId ?? "demo-project";
  const riskLevel: RiskLevel = repoTask?.riskLevel ?? storedDetail?.riskLevel ?? input.riskTier ?? "MEDIUM";
  const riskScore =
    typeof repoTask?.riskScore === "number"
      ? repoTask.riskScore
      : typeof storedDetail?.riskScore === "number"
        ? storedDetail.riskScore
        : typeof input.riskScore === "number"
          ? input.riskScore
          : riskLevel === "HIGH"
            ? 85
            : riskLevel === "MEDIUM"
              ? 55
              : 20;
  const prompt = repoTask?.prompt ?? storedDetail?.prompt ?? input.prompt ?? title;
  const recommendedMitigations =
    repoTask?.recommendedMitigations ??
    storedDetail?.recommendedMitigations ??
    input.recommendedMitigations ?? ["Input validation & boundary enforcement"];

  // Authoritative Human Approval Gate lookup from the append-only audit ledger.
  let ledgerStatus: "APPROVED" | "REJECTED" | "PENDING" = "PENDING";
  let approvalEntryId: string | undefined;
  let approvalEntryHash: string | undefined;
  let approvedGuardrails: string[] = [];

  if (riskLevel === "HIGH") {
    const decision = await getLatestTaskDecision(runtime.ledger, input.taskId, projectId);
    ledgerStatus = decision.status;
    if (decision.entry) {
      approvalEntryId = decision.entry.id;
      approvalEntryHash = decision.entry.entryHash;
      approvedGuardrails = [...decision.entry.selectedMitigations];
    }
  }

  const effectiveAutonomyState: AutonomyState | undefined =
    riskLevel === "HIGH"
      ? ledgerStatus === "APPROVED"
        ? "APPROVED"
        : ledgerStatus === "REJECTED"
          ? "REJECTED"
          : "BLOCKED_APPROVAL"
      : undefined;

  const route = routeAutonomy({ riskTier: riskLevel, autonomyState: effectiveAutonomyState });

  const common = {
    taskId: input.taskId,
    projectId,
    title,
    domain: storedDetail?.domain,
    category: storedDetail?.category,
    riskLevel,
    riskScore,
    whyRisky: storedDetail?.whyRisky ?? input.whyRisky,
    whatCouldGoWrong: storedDetail?.whatCouldGoWrong ?? input.whatCouldGoWrong,
    blastRadius: storedDetail?.blastRadius,
    blastRadiusScore: storedDetail?.blastRadiusScore,
    affectedLayers: storedDetail?.affectedLayers,
    riskDimensions: storedDetail?.riskDimensions,
    recommendedAction: storedDetail?.recommendedAction ?? input.recommendedAction,
    recommendedMitigations,
    approvalStatus: (riskLevel === "HIGH" ? ledgerStatus : "NOT_REQUIRED") as TaskExecutionResponse["approvalStatus"],
    action: route.action,
    events,
    ...(approvalEntryId ? { approvalEntryId } : {}),
    ...(approvalEntryHash ? { approvalEntryHash } : {}),
  };

  if (route.action === "HALT") {
    emit("STARTED", `Routing HIGH-risk task "${title}"`);
    emit("HIGH_RISK_INTERCEPTED", "Task was REJECTED in the Human Approval Gate — execution remains halted.");
    const response: TaskExecutionResponse = {
      ...common,
      ok: false,
      blocked: true,
      code: "TASK_REJECTED",
      state: "REJECTED",
      message: "Execution halted: this HIGH-risk task was rejected in the audit ledger.",
    };
    cacheTaskExecution(response);
    return response;
  }

  if (route.action === "HUMAN_APPROVAL_GATE") {
    emit("STARTED", `Routing HIGH-risk task "${title}"`);
    emit(
      "HIGH_RISK_INTERCEPTED",
      "HIGH risk intercepted before code generation. Human Approval Gate decision is required.",
    );
    const response: TaskExecutionResponse = {
      ...common,
      ok: false,
      blocked: true,
      code: "HUMAN_APPROVAL_REQUIRED",
      state: "BLOCKED_APPROVAL",
      message: "HIGH-risk task is blocked until an authorized security_reviewer or admin approves it in the Human Approval Gate.",
    };
    cacheTaskExecution(response);
    return response;
  }

  // Generate code + run static checks + probe sandbox honestly.
  try {
    emit("STARTED", `Routing ${riskLevel}-risk task "${title}"`);
    emit(
      "GENERATING",
      riskLevel === "HIGH"
        ? `Generating guardrailed TypeScript implementation (${approvedGuardrails.length} approved control(s))`
        : `Generating TypeScript implementation & Vitest test suite`,
    );

    const guardrailsToApply =
      riskLevel === "HIGH" && ledgerStatus === "APPROVED"
        ? [...new Set([...approvedGuardrails, ...(input.selectedMitigations ?? [])])]
        : [...(input.selectedMitigations ?? recommendedMitigations.slice(0, 1))];

    const generator = createCodeGenerator({ forceFallback: options.forceFallbackGenerator });
    const generatedCode = await generator.generate({
      taskId: input.taskId,
      title,
      prompt,
      riskTier: riskLevel,
      selectedMitigations: guardrailsToApply,
      baseFiles: input.baseFiles,
    });
    emit("GENERATED", `Generated ${generatedCode.files.length} files (source: ${generatedCode.source})`);

    const baseFiles = input.baseFiles ?? {};
    const diff =
      generatedCode.files.length > 0
        ? createReviewableDiff(generatedCode.files, baseFiles)
        : undefined;

    emit("VERIFICATION_STARTED", "Running static analysis (Tree-sitter / Semgrep) and isolated test sandbox");
    const staticChecker = createStaticChecker();
    const staticCheck = await staticChecker.check({
      files: generatedCode.files,
      guardrails: generatedCode.guardrails,
    });

    const tests =
      staticCheck.status === "FAIL" || staticCheck.status === "ERROR"
        ? {
            status: "SKIPPED" as const,
            mode: "fallback" as const,
            stdout: "",
            stderr: "",
            exitCode: null,
            coverage: null,
            reason: "Static checks did not pass; generated tests were not executed.",
          }
        : await createSandboxRunner().run({
            files: generatedCode.files,
            guardrails: generatedCode.guardrails,
          });

    const verification = combineVerification(staticCheck, tests, generatedCode.unimplementedGuardrails);
    emit(
      "VERIFICATION_COMPLETED",
      `Verification: ${verification.status}; static: ${staticCheck.status}; tests: ${tests.status}${tests.reason ? ` (${tests.reason})` : ""}`,
    );

    let state: AutonomyState;
    if (route.requirePeerReview) {
      state = "PEER_REVIEW";
      emit("PEER_REVIEW_REQUIRED", "Diff ready — MEDIUM-risk task requires peer review before merge");
    } else if (verification.status === "PASS") {
      state = "COMPLETED";
      emit("COMPLETED", "Static checks and isolated sandbox tests passed");
    } else if (verification.status === "SKIPPED") {
      state = "VERIFICATION_PENDING";
      emit("COMPLETED", "Code generated; sandbox execution skipped (Docker unavailable) — verification pending");
    } else {
      state = "FAILED";
      emit("FAILED", `Verification finished with status ${verification.status}`);
    }

    const message =
      state === "PEER_REVIEW"
        ? "Generated code and unified diff ready for peer review (MEDIUM risk)."
        : state === "COMPLETED"
          ? "Generated code verified with static checks and isolated sandbox tests."
          : state === "VERIFICATION_PENDING"
            ? "Generated code and ran offline static checks; sandbox tests skipped because Docker is unavailable."
            : `Execution completed with verification status: ${verification.status}.`;

    const response: TaskExecutionResponse = {
      ...common,
      ok: true,
      blocked: false,
      state,
      message,
      events,
      generatedCode,
      ...(diff ? { diff } : {}),
      verification,
    };
    cacheTaskExecution(response);
    return response;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    emit("FAILED", detail);
    const response: TaskExecutionResponse = {
      ...common,
      ok: false,
      blocked: false,
      code: "EXECUTION_FAILED",
      state: "FAILED",
      message: detail,
    };
    cacheTaskExecution(response);
    return response;
  }
}
