// Read-time dimension back-fill: tasks persisted with all-zero `riskDimensions`
// (an LLM that copied the schema example's `0` placeholders) must display
// filled "Risk breakdown" bars when read back, without requiring a
// re-analysis. `buildRecord` normalizes the dimensions from the stored risk
// score + category at read time (lib/governance/projects.ts).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearLocalProjectsForTests,
  createLocalProjectRepository,
  type ProjectOwnerRef,
} from "@lib/governance/projects";
import { clearAnalyzedGovernanceTasks } from "@lib/governance/taskRegistry";
import type { StoredTaskDetail } from "@lib/governance/taskRegistry";
import type { RiskDimensions } from "@lib/risk/types";

const ZEROS: RiskDimensions = {
  dataSensitivity: 0,
  authAuthzImpact: 0,
  financialBillingExposure: 0,
  infraSchemaMutation: 0,
  externalApiBlastRadius: 0,
};

const OWNER: ProjectOwnerRef = { id: "user-backfill", email: "backfill@example.com" };

function makeTask(overrides: Partial<StoredTaskDetail> = {}): StoredTaskDetail {
  return {
    id: "task-backfill-1",
    projectId: "proj-backfill",
    title: "Authentication & Session Handling",
    prompt: "Add JWT auth",
    riskLevel: "HIGH",
    riskScore: 80,
    recommendedMitigations: ["Short-lived tokens"],
    source: "local-registry",
    category: "SECURITY",
    riskDimensions: { ...ZEROS },
    ...overrides,
  };
}

beforeEach(() => {
  clearAnalyzedGovernanceTasks();
  clearLocalProjectsForTests();
});

afterEach(() => {
  clearAnalyzedGovernanceTasks();
  clearLocalProjectsForTests();
});

describe("buildRecord read-time dimension back-fill", () => {
  it("derives non-zero dimensions for a task stored with all-zero dimensions + a real score", async () => {
    const env = { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" as const };
    const repo = createLocalProjectRepository({ env });

    const task = makeTask({ riskDimensions: { ...ZEROS }, riskScore: 80, category: "SECURITY" });
    await repo.upsertFromAnalysis({
      projectId: "proj-backfill",
      projectName: "Backfill Test",
      description: "Add JWT auth",
      owner: OWNER,
      tasks: [task],
    });

    const record = await repo.getById("proj-backfill");
    expect(record).not.toBeNull();
    const stored = record!.tasks[0];
    // SECURITY → authAuthzImpact is the primary dimension → full score.
    expect(stored.riskDimensions!.authAuthzImpact).toBe(80);
    // Every dimension is non-zero → no empty bars.
    for (const value of Object.values(stored.riskDimensions!)) {
      expect(value).toBeGreaterThan(0);
    }
  });

  it("preserves non-zero dimensions that were stored correctly", async () => {
    const env = { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" as const };
    const repo = createLocalProjectRepository({ env });

    const real: RiskDimensions = {
      dataSensitivity: 70,
      authAuthzImpact: 85,
      financialBillingExposure: 30,
      infraSchemaMutation: 45,
      externalApiBlastRadius: 40,
    };
    const task = makeTask({ id: "task-real", projectId: "proj-real", riskDimensions: { ...real }, riskScore: 80 });
    await repo.upsertFromAnalysis({
      projectId: "proj-real",
      projectName: "Real Dims",
      description: "Add JWT auth",
      owner: OWNER,
      tasks: [task],
    });

    const record = await repo.getById("proj-real");
    expect(record!.tasks[0].riskDimensions).toEqual(real);
  });

  it("leaves all-zero dimensions unchanged when the score is also 0", async () => {
    const env = { ...process.env, GOVERNANCE_AUDIT_STORE: "memory" as const };
    const repo = createLocalProjectRepository({ env });

    const task = makeTask({
      id: "task-zero-score",
      projectId: "proj-zero",
      riskDimensions: { ...ZEROS },
      riskScore: 0,
      riskLevel: "LOW",
      category: "UI",
    });
    await repo.upsertFromAnalysis({
      projectId: "proj-zero",
      projectName: "Zero Score",
      description: "Restyle a button",
      owner: OWNER,
      tasks: [task],
    });

    const record = await repo.getById("proj-zero");
    // A zero score leaves the all-zero dimensions alone (nothing to derive).
    expect(record!.tasks[0].riskDimensions).toEqual(ZEROS);
  });
});
