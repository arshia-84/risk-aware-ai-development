// Persistence bridge for `POST /api/projects/analyze`.
//
// When PostgreSQL/Prisma is reachable (`runtime.mode === "prisma"`), creates or
// updates `Project` and `TaskComponent` rows in PostgreSQL.
//
// Otherwise (local/sandbox mode), registers every analyzed component into the
// local analyzed task registry under `projectId` (default: `demo-project`) so
// `POST /api/tasks/[id]/approve`, `POST /api/tasks/[id]/reject`,
// `POST /api/tasks/[id]/execute`, and `POST /api/vcs/pull-request` can operate
// on real analyzed tasks without needing a database.

import type { PrismaLikeClient } from "../audit/prismaStore";
import type { AnalyzedComponent } from "../risk/types";
import { DEMO_PROJECT_ID, registerAnalyzedGovernanceTasks, type StoredTaskDetail } from "./demoCatalog";
import type { GovernanceRuntime } from "./runtime";

export interface PersistAnalysisInput {
  projectId?: string;
  projectName?: string;
  prompt: string;
  components: readonly AnalyzedComponent[];
}

export interface PersistAnalysisOutcome {
  projectId: string;
  persisted: "database" | "local-registry" | "none";
}

export function toStoredTaskDetail(
  component: AnalyzedComponent,
  projectId: string,
  prompt: string,
  source: "database" | "demo-catalog",
): StoredTaskDetail {
  const mitigations =
    component.recommendedMitigations && component.recommendedMitigations.length > 0
      ? [...component.recommendedMitigations]
      : ["Input validation & boundary enforcement", "Security review & test verification"];

  return {
    id: component.id,
    projectId,
    title: component.title,
    prompt: `${prompt.trim()} — ${component.recommendedAction}`,
    riskLevel: component.riskLevel,
    riskScore: component.riskScore,
    recommendedMitigations: mitigations,
    source,
    domain: component.domain,
    category: component.category,
    whyRisky: component.whyRisky,
    whatCouldGoWrong: component.whatCouldGoWrong,
    blastRadius: component.blastRadius,
    blastRadiusScore: component.blastRadiusScore,
    affectedLayers: [...component.affectedLayers],
    riskDimensions: { ...component.riskDimensions },
    recommendedAction: component.recommendedAction,
    potentialConsequences: component.potentialConsequences ? [...component.potentialConsequences] : undefined,
  };
}

export async function persistAnalyzedProject(
  runtime: GovernanceRuntime | null,
  input: PersistAnalysisInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PersistAnalysisOutcome> {
  const projectId = input.projectId?.trim() || DEMO_PROJECT_ID;
  const projectName = input.projectName?.trim() || "Risk-Aware Project";

  if (runtime?.mode === "prisma") {
    const prismaClient = (runtime.tasks as unknown as { prismaClient?: PrismaLikeClient }).prismaClient;
    if (prismaClient?.project?.upsert && prismaClient.taskComponent?.upsert) {
      const upsertProject = prismaClient.project.upsert.bind(prismaClient.project);
      const upsertTask = prismaClient.taskComponent.upsert.bind(prismaClient.taskComponent);
      try {
        await upsertProject({
          where: { id: projectId },
          update: { name: projectName, description: input.prompt },
          create: {
            id: projectId,
            name: projectName,
            description: input.prompt,
            overallRiskScore: Math.round(
              input.components.reduce((acc, c) => Math.max(acc, c.riskScore), 0),
            ),
            status: "ACTIVE",
            ownerId: "system-owner",
          },
        });

        for (const component of input.components) {
          const taskStatus = component.riskLevel === "HIGH" ? "BLOCKED_APPROVAL" : "PENDING";
          const mitigations = JSON.stringify(component.recommendedMitigations ?? []);
          await upsertTask({
            where: { id: component.id },
            update: {
              projectId,
              title: component.title,
              category: component.category ?? component.domain,
              riskLevel: component.riskLevel,
              riskScore: Math.round(component.riskScore),
              status: taskStatus,
              dimensions: component.riskDimensions,
              reasoning: component.whyRisky,
              failureModes: component.whatCouldGoWrong,
              mitigations,
            },
            create: {
              id: component.id,
              projectId,
              title: component.title,
              category: component.category ?? component.domain,
              riskLevel: component.riskLevel,
              riskScore: Math.round(component.riskScore),
              status: taskStatus,
              dimensions: component.riskDimensions,
              reasoning: component.whyRisky,
              failureModes: component.whatCouldGoWrong,
              mitigations,
            },
          });
        }

        return { projectId, persisted: "database" };
      } catch {
        // Fall through to local registry if DB schema/owner constraints fail.
      }
    }
  }

  const storedTasks = input.components.map((component) =>
    toStoredTaskDetail(component, projectId, input.prompt, "demo-catalog"),
  );
  registerAnalyzedGovernanceTasks(storedTasks, env);
  return { projectId, persisted: "local-registry" };
}
