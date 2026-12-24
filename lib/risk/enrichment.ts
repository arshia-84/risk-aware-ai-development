// Deterministic governance metadata enrichment for analyzed risk components.
//
// Enriches each `AnalyzedComponent` with category, blast-radius score & summary,
// concrete potential consequences, and recommended security mitigations.
// All values are derived server-side from deterministic rules so the Approval
// Gate and Audit Ledger always verify against trusted controls.

import type { AnalyzedComponent, ComponentCategory, RiskDimensions } from "./types";

const DOMAIN_CATEGORY_MAP: Record<string, ComponentCategory> = {
  security: "SECURITY",
  financial: "PAYMENTS",
  data: "DATA",
  infrastructure: "INFRASTRUCTURE",
  integration: "API",
  frontend: "UI",
  crud: "CRUD",
  quality: "QUALITY",
  general: "GENERAL",
};

const DOMAIN_MITIGATIONS: Record<string, string[]> = {
  security: [
    "Short-lived signed session tokens & secure cookie flags",
    "Enforce explicit RBAC authorization & default-deny checks",
    "Rate-limit authentication endpoints & input validation",
  ],
  financial: [
    "Verify raw-body webhook HMAC signatures (timing-safe)",
    "Enforce idempotency keys & ledger reconciliation",
    "Input validation & bounded rate limiting on billing endpoints",
  ],
  data: [
    "Parameterized queries & tenant isolation predicates",
    "Strict input validation & schema boundary enforcement",
    "Dry-run rollback plan & peer review of schema changes",
  ],
  infrastructure: [
    "Feature-flag rollout & automated health checks",
    "Immutable container image & secret isolation",
    "Verified rollback runbook prior to deploy",
  ],
  integration: [
    "Verify webhook HMAC signatures on inbound payloads",
    "Bounded rate limiting & exponential backoff with circuit breaker",
    "Strict input validation & response contract checks",
  ],
  frontend: [
    "Escaped JSX rendering & strict TypeScript prop contracts",
    "Accessibility & UI snapshot coverage",
  ],
  crud: [
    "Parameterized queries & idempotency keys on mutations",
    "Input validation on create/update payloads",
  ],
  quality: [
    "Enforce regression test coverage threshold before merge",
    "Isolated verification suite execution",
  ],
  general: [
    "Input validation & strict boundary checks",
    "Automated unit test verification prior to merge",
  ],
};

const HIGH_KEYWORD_MITIGATIONS: Array<{ pattern: RegExp; mitigations: string[] }> = [
  {
    pattern: /\b(auth|oauth|jwt|session|login|password|token)\b/i,
    mitigations: [
      "Short-lived signed session tokens & HttpOnly/SameSite cookies",
      "Rate-limit auth attempts & strict input validation",
    ],
  },
  {
    pattern: /\b(payment|billing|stripe|invoice|charge|subscription|webhook)\b/i,
    mitigations: [
      "Verify raw-body webhook HMAC signatures",
      "Enforce idempotency keys & exact-amount ledger checks",
    ],
  },
  {
    pattern: /\b(rbac|role|permission|authoriz|acl)\b/i,
    mitigations: [
      "Default-deny RBAC authorization & least-privilege matrix",
      "Centralized IDOR & role-matrix test suite",
    ],
  },
  {
    pattern: /\b(encrypt|crypto|hash|secret|cipher)\b/i,
    mitigations: [
      "Managed key rotation & constant-time cryptographic verification",
      "Never log ciphertext or secret material",
    ],
  },
];

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function inferCategory(component: Pick<AnalyzedComponent, "title" | "domain">): ComponentCategory {
  const domain = component.domain.trim().toLowerCase();
  if (DOMAIN_CATEGORY_MAP[domain]) return DOMAIN_CATEGORY_MAP[domain];
  const text = `${component.title} ${domain}`.toLowerCase();
  if (/payment|billing|stripe|invoice/.test(text)) return "PAYMENTS";
  if (/auth|rbac|session|jwt|security|encrypt/.test(text)) return "SECURITY";
  if (/database|schema|sql|tenant|data/.test(text)) return "DATA";
  if (/api|webhook|integration|http/.test(text)) return "API";
  if (/infra|deploy|docker|ci|cloud|kubernetes/.test(text)) return "INFRASTRUCTURE";
  if (/ui|frontend|layout|modal|css/.test(text)) return "UI";
  if (/crud|task|project|kanban/.test(text)) return "CRUD";
  if (/test|qa|verif/.test(text)) return "QUALITY";
  return "GENERAL";
}

export function computeBlastRadiusScore(component: Pick<AnalyzedComponent, "riskDimensions" | "affectedLayers" | "riskScore">): number {
  const dims: RiskDimensions = component.riskDimensions;
  const layerFactor = Math.min(100, component.affectedLayers.length * 22);
  const raw =
    0.28 * dims.authAuthzImpact +
    0.24 * dims.externalApiBlastRadius +
    0.22 * dims.dataSensitivity +
    0.16 * dims.infraSchemaMutation +
    0.1 * layerFactor;
  const clamped = Math.max(raw, component.riskScore * 0.9);
  return Math.max(0, Math.min(100, Math.round(clamped)));
}

export function describeBlastRadius(
  component: Pick<AnalyzedComponent, "riskDimensions" | "affectedLayers" | "riskLevel" | "riskScore">,
  blastRadiusScore: number,
): string {
  const band =
    blastRadiusScore >= 75 ? "CRITICAL" : blastRadiusScore >= 50 ? "ELEVATED" : "CONTAINED";
  const layers =
    component.affectedLayers.length > 0 ? component.affectedLayers.join(", ") : "application layer";
  const d = component.riskDimensions;
  return `${band} (${blastRadiusScore}/100) across [${layers}] — Auth/AuthZ ${d.authAuthzImpact}/100, Data Sensitivity ${d.dataSensitivity}/100, External API ${d.externalApiBlastRadius}/100, Infra/Schema ${d.infraSchemaMutation}/100.`;
}

export function derivePotentialConsequences(
  component: Pick<AnalyzedComponent, "whatCouldGoWrong" | "domain" | "riskLevel" | "riskDimensions">,
): string[] {
  const list: string[] = [];
  const sentences = component.whatCouldGoWrong
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  list.push(...sentences);

  const domain = component.domain.trim().toLowerCase();
  if (domain === "financial" || component.riskDimensions.financialBillingExposure >= 60) {
    list.push("Direct revenue loss, duplicate charges, or PCI/compliance incident");
  }
  if (domain === "security" || component.riskDimensions.authAuthzImpact >= 70) {
    list.push("Account takeover or privilege escalation affecting all active users");
  }
  if (component.riskDimensions.dataSensitivity >= 60 || domain === "data") {
    list.push("Unauthorized cross-tenant data exposure or irreversible schema corruption");
  }
  if (component.riskDimensions.externalApiBlastRadius >= 60 || domain === "integration") {
    list.push("Cascading upstream outage or leaked external payloads");
  }
  if (component.riskLevel === "LOW" && list.length < 2) {
    list.push("Reversible UI or minor behavioral regression caught in automated tests");
  }
  return uniqueStrings(list).slice(0, 5);
}

export function deriveRecommendedMitigations(
  component: Pick<AnalyzedComponent, "title" | "domain" | "riskLevel" | "policyOverride" | "recommendedAction">,
): string[] {
  const list: string[] = [];
  const domain = component.domain.trim().toLowerCase();
  const domainDefaults = DOMAIN_MITIGATIONS[domain] ?? DOMAIN_MITIGATIONS.general;
  list.push(...domainDefaults);

  const searchable = `${component.title} ${component.domain} ${component.policyOverride ?? ""}`;
  for (const rule of HIGH_KEYWORD_MITIGATIONS) {
    if (rule.pattern.test(searchable)) {
      list.push(...rule.mitigations);
    }
  }

  if (component.riskLevel === "HIGH" && list.length < 2) {
    list.push("Mandatory security_reviewer approval & immutable audit ledger entry");
  }
  if (component.riskLevel === "MEDIUM" && list.length < 2) {
    list.push("Peer review of generated code diff before merge");
  }
  if (list.length === 0) {
    list.push("Automated static checks & unit test verification");
  }

  return uniqueStrings(list).slice(0, 5);
}

/** Enriches a single analyzed component with governance & blast-radius metadata. */
export function enrichAnalyzedComponent(component: AnalyzedComponent): AnalyzedComponent {
  const category = component.category ?? inferCategory(component);
  const blastRadiusScore = component.blastRadiusScore ?? computeBlastRadiusScore(component);
  const blastRadius = component.blastRadius ?? describeBlastRadius(component, blastRadiusScore);
  const potentialConsequences = component.potentialConsequences ?? derivePotentialConsequences(component);
  const recommendedMitigations = component.recommendedMitigations ?? deriveRecommendedMitigations(component);

  return {
    ...component,
    category,
    blastRadiusScore,
    blastRadius,
    potentialConsequences,
    recommendedMitigations,
  };
}

export function enrichAnalysisComponents(components: readonly AnalyzedComponent[]): AnalyzedComponent[] {
  return components.map(enrichAnalyzedComponent);
}
