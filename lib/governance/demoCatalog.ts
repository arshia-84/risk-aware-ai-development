// Trusted, server-side catalog for the `/demo` approval gate.
//
// The prototype dashboard (`src/components/RiskAwareDemo.tsx`) renders simulated
// HIGH-risk components. In production those components live in
// `Project`/`TaskComponent` rows (see `lib/governance/prismaTasks.ts`), but the
// demo has no database. To keep the governance pipeline honest, the demo's
// HIGH-risk tasks and their recommended mitigations must come from a trusted
// server-side source — never from the browser payload. That is this file.
//
// Everything here is static and deterministic. The values mirror the demo's
// `buildSimulatedComponents()` definitions (title, risk score, mitigations).

import type { GovernanceTask } from "./tasks";

/** Synthetic project id used by the demo; `GET /api/projects/demo-project/audit`. */
export const DEMO_PROJECT_ID = "demo-project";

export const DEMO_TASKS: readonly GovernanceTask[] = [
  {
    id: "authentication",
    projectId: DEMO_PROJECT_ID,
    title: "Authentication",
    prompt: "Implement session issuance with password hashing, MFA review, and HttpOnly/SameSite cookie attributes.",
    riskLevel: "HIGH",
    riskScore: 88,
    recommendedMitigations: [
      "Argon2id/bcrypt hashing & short-lived access tokens",
      "HttpOnly, Secure, SameSite=Lax cookies + MFA review",
    ],
    source: "demo-catalog",
  },
  {
    id: "payment-integration",
    projectId: DEMO_PROJECT_ID,
    title: "Payment Integration",
    prompt: "Implement billing webhook verification with raw-body HMAC signature checks and idempotent subscription reconciliation.",
    riskLevel: "HIGH",
    riskScore: 94,
    recommendedMitigations: [
      "Verify raw-body webhook HMAC signatures",
      "Enforce idempotency keys & ledger reconciliation",
    ],
    source: "demo-catalog",
  },
  {
    id: "authorization-system",
    projectId: DEMO_PROJECT_ID,
    title: "Authorization System",
    prompt: "Implement a default-deny RBAC/ABAC policy engine with a centralized permission matrix and IDOR test coverage.",
    riskLevel: "HIGH",
    riskScore: 91,
    recommendedMitigations: [
      "Default-deny policy evaluation on every route",
      "Centralized permission matrix + IDOR test suite",
    ],
    source: "demo-catalog",
  },
];

export function findDemoTask(taskId: string): GovernanceTask | null {
  return DEMO_TASKS.find((task) => task.id === taskId) ?? null;
}
