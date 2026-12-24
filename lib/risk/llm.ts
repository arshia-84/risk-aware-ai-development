// Requirement decomposition — turns a natural-language prompt into atomic
// components with 5 risk dimensions.
//
// Two paths, both producing the same zod-validated shape:
//   1. LLM (when OPENAI_API_KEY is set) — real decomposition via OpenAI's
//      structured JSON output. Any failure falls back deterministically.
//   2. Fallback (default / offline) — deterministic keyword heuristic. Always
//      works, is fully unit-testable, and is clearly marked "fallback".
//
// The LLM only *decomposes* and fills dimensions — the weighted score and all
// policy overrides are computed deterministically downstream (policyEngine),
// never handed to the model.

import { z } from "zod";
import type { DecomposedComponent, RiskDimensions } from "./types";

// ── Stable ids ──────────────────────────────────────────────────────────────
/** FNV-1a hash of prompt + title → stable component id (deterministic). */
function stableId(prompt: string, title: string): string {
  const s = `${prompt}::${title}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `c-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

// ── LLM decomposition (optional, best-effort) ───────────────────────────────

const LLM_COMPONENT_SCHEMA = z.object({
  title: z.string().min(1).max(200),
  domain: z.string().min(1).max(80),
  affectedLayers: z.array(z.string().min(1).max(80)).max(12),
  riskDimensions: z.object({
    dataSensitivity: z.number().min(0).max(100),
    authAuthzImpact: z.number().min(0).max(100),
    financialBillingExposure: z.number().min(0).max(100),
    infraSchemaMutation: z.number().min(0).max(100),
    externalApiBlastRadius: z.number().min(0).max(100),
  }),
  whyRisky: z.string().min(1).max(2000),
  whatCouldGoWrong: z.string().min(1).max(2000),
  recommendedAction: z.string().min(1).max(2000),
});

const LLM_RESPONSE_SCHEMA = z.object({
  components: z.array(LLM_COMPONENT_SCHEMA).min(1).max(12),
});

const SYSTEM_PROMPT = `You are the requirement decomposition engine for a risk-aware AI development system.
Given a natural-language prompt, decompose it into 1–12 atomic engineering components.
For each component: provide title, domain, affectedLayers, riskDimensions (0–100 each), whyRisky, whatCouldGoWrong, recommendedAction.
IMPORTANT: do NOT assign risk scores, tiers, or scores — scores are computed deterministically after you return.
Respond with ONLY a JSON object: { "components": [ ... ] }. No prose, no markdown fences.`;

async function decomposeViaLLM(prompt: string): Promise<DecomposedComponent[]> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
  if (!apiKey) throw new Error("OPENAI_API_KEY not set");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        temperature: 0.2,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
      }),
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw new Error(`OpenAI request failed: HTTP ${res.status}`);

  interface ChatResponse {
    choices?: Array<{ message?: { content?: string } }>;
  }
  const data = (await res.json()) as ChatResponse;
  const content: string | undefined = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenAI returned no message content");

  const parsed = LLM_RESPONSE_SCHEMA.parse(JSON.parse(content));
  return parsed.components.map((c) => ({ ...c, id: stableId(prompt, c.title) }));
}

// ── Deterministic fallback decomposition ────────────────────────────────────

interface HeuristicTemplate {
  id: string;
  keyword: RegExp;
  title: string;
  domain: string;
  layers: string[];
  dimensions: RiskDimensions;
  whyRisky: string;
  whatCouldGoWrong: string;
  recommendedAction: string;
}

const TEMPLATES: HeuristicTemplate[] = [
  {
    id: "auth",
    keyword: /\b(auth\w*|oauth\w*|jwt\w*|session\w*|login\w*|token\w*|cognito|clerk|password\w*)\b/i,
    title: "Authentication & Session Handling",
    domain: "security",
    layers: ["frontend", "backend", "database"],
    dimensions: { dataSensitivity: 70, authAuthzImpact: 88, financialBillingExposure: 30, infraSchemaMutation: 45, externalApiBlastRadius: 35 },
    whyRisky: "Auth flows touch every user account and session; mistakes cascade across the whole product.",
    whatCouldGoWrong: "Broken login/authorization, token leakage, session hijacking, or privilege escalation.",
    recommendedAction: "Review full auth flow end-to-end; add integration tests for login, token refresh, and session expiry; run under a HIGH-risk gate.",
  },
  {
    id: "payments",
    keyword: /\b(payment\w*|billing\w*|stripe\w*|invoice\w*|charge\w*|subscription\w*|checkout\w*|payout\w*)\b/i,
    title: "Payments & Billing",
    domain: "financial",
    layers: ["backend", "frontend", "external-ap"],
    dimensions: { dataSensitivity: 70, authAuthzImpact: 60, financialBillingExposure: 88, infraSchemaMutation: 40, externalApiBlastRadius: 55 },
    whyRisky: "Moves real money; an error here is a direct financial or legal incident.",
    whatCouldGoWrong: "Double-charges, incorrect amounts, refund failures, PCI/compliance exposure.",
    recommendedAction: "Keep under a HIGH-risk gate; require human approval; add idempotency and exact-amount verification tests.",
  },
  {
    id: "rbac",
    keyword: /\b(rbac\w*|role\w*|permission\w*|authoriz\w*|access control|acl)\b/i,
    title: "Role-Based Access Control",
    domain: "security",
    layers: ["backend", "frontend", "database"],
    dimensions: { dataSensitivity: 55, authAuthzImpact: 85, financialBillingExposure: 25, infraSchemaMutation: 40, externalApiBlastRadius: 40 },
    whyRisky: "Weak RBAC exposes data or actions to unauthorized roles.",
    whatCouldGoWrong: "Privilege escalation, unauthorized read/write, audit-trail gaps.",
    recommendedAction: "Require security_reviewer/admin approval; add tests for every role × action pairing.",
  },
  {
    id: "workspace",
    keyword: /\b(team\w*|workspace\w*|organization\w*|multi-tenant)\b/i,
    title: "Team Workspace & Tenant Isolation",
    domain: "data",
    layers: ["backend", "database"],
    dimensions: { dataSensitivity: 62, authAuthzImpact: 42, financialBillingExposure: 15, infraSchemaMutation: 50, externalApiBlastRadius: 25 },
    whyRisky: "Workspace boundaries govern multi-user isolation and shared visibility.",
    whatCouldGoWrong: "Cross-workspace record exposure or stale membership state across teams.",
    recommendedAction: "Generate tenant-scoped queries for peer review and verify cross-team isolation tests.",
  },
  {
    id: "health",
    keyword: /\b(\/health|\/status|health[\s-]?(?:check|endpoint|route|probe)|status[\s-]?(?:endpoint|route)|readiness|liveness|ping[\s-]?(?:endpoint|route))\b/i,
    title: "Health & Status Endpoint",
    domain: "api",
    layers: ["backend"],
    dimensions: { dataSensitivity: 4, authAuthzImpact: 4, financialBillingExposure: 0, infraSchemaMutation: 4, externalApiBlastRadius: 4 },
    whyRisky: "Read-only health/status probe returning non-sensitive operational metadata.",
    whatCouldGoWrong: "Exposing internal version metadata or causing false-positive load-balancer failures if misconfigured.",
    recommendedAction: "Proceed autonomously with static checks and response contract verification.",
  },
  {
    id: "crud",
    keyword: /\b(crud|kanban|project management|task management|task board|todo list)\b/i,
    title: "Project & Task CRUD Operations",
    domain: "crud",
    layers: ["frontend", "backend"],
    dimensions: { dataSensitivity: 22, authAuthzImpact: 15, financialBillingExposure: 10, infraSchemaMutation: 18, externalApiBlastRadius: 15 },
    whyRisky: "Standard entity list and update handlers sit behind upstream boundaries.",
    whatCouldGoWrong: "Duplicate submissions, stale optimistic UI state, or pagination boundary bugs.",
    recommendedAction: "Auto-generate with AI and run standard input boundary and unit tests.",
  },
  {
    id: "encryption",
    keyword: /\b(encrypt|aes|crypto|hash|secret|token|cipher|rsa|bcrypt|argon)\b/i,
    title: "Cryptography & Secrets Handling",
    domain: "security",
    layers: ["backend", "database"],
    dimensions: { dataSensitivity: 72, authAuthzImpact: 70, financialBillingExposure: 20, infraSchemaMutation: 45, externalApiBlastRadius: 40 },
    whyRisky: "Cryptographic mistakes are effectively permanent and hard to detect in production.",
    whatCouldGoWrong: "Plaintext secrets, weak keys, tampered ciphertext, leaked key material.",
    recommendedAction: "Keep keys in a secrets manager; never log ciphertext; review the crypto design with security.",
  },
  {
    id: "data",
    keyword: /\b(data|database|schema|migration|column|query|pii|privacy|sql)\b/i,
    title: "Data & Schema Changes",
    domain: "data",
    layers: ["database", "backend"],
    dimensions: { dataSensitivity: 78, authAuthzImpact: 35, financialBillingExposure: 25, infraSchemaMutation: 62, externalApiBlastRadius: 40 },
    whyRisky: "Schema migrations and data access affect every consumer of the table.",
    whatCouldGoWrong: "Data loss, failed migration, corrupted reads, unintended schema drift.",
    recommendedAction: "Generate a reviewed SQL migration; run forward/backward tests in CI before merge.",
  },
  {
    id: "infra",
    keyword: /\b(deploy|infra|kubernetes|docker|ci|build|terraform|cloud|server|runtime)\b/i,
    title: "Infrastructure & Deployment",
    domain: "infrastructure",
    layers: ["infrastructure", "ci/cd"],
    dimensions: { dataSensitivity: 40, authAuthzImpact: 45, financialBillingExposure: 35, infraSchemaMutation: 70, externalApiBlastRadius: 45 },
    whyRisky: "Infra changes affect availability and can roll out broken config to all environments.",
    whatCouldGoWrong: "Deploy failure, outage, misconfigured networking, lost state.",
    recommendedAction: "Stage behind feature flag; verify health checks; require rollback plan before deploy.",
  },
  {
    id: "api",
    keyword: /\b(api|integration|webhook|external|endpoint|third-party|http|graphql)\b/i,
    title: "External API Integration",
    domain: "integration",
    layers: ["backend", "frontend"],
    dimensions: { dataSensitivity: 45, authAuthzImpact: 55, financialBillingExposure: 30, infraSchemaMutation: 30, externalApiBlastRadius: 72 },
    whyRisky: "Third-party APIs fail, rate-limit, or leak data — the blast radius can exceed the app.",
    whatCouldGoWrong: "Timeouts, rate-limit exhaustion, upstream data exposure, broken contracts.",
    recommendedAction: "Add retry with backoff, circuit breaker, and contract tests for every external endpoint.",
  },
  {
    id: "ui",
    keyword: /\b(ui|frontend|dashboard|button|component|style|css|page|layout|screen|modal)\b/i,
    title: "UI & Dashboard Components",
    domain: "frontend",
    layers: ["frontend"],
    dimensions: { dataSensitivity: 30, authAuthzImpact: 20, financialBillingExposure: 15, infraSchemaMutation: 20, externalApiBlastRadius: 25 },
    whyRisky: "Frontend changes are low-risk but can still break rendering or expose state.",
    whatCouldGoWrong: "Layout breaks, visual regressions, broken clicks, awkward loading states.",
    recommendedAction: "Cover with component tests; keep changes isolated and review screenshots before merge.",
  },
  {
    id: "testing",
    keyword: /\b(test|spec|qa|verification|e2e|unit|integration|ci)\b/i,
    title: "Testing & Verification",
    domain: "quality",
    layers: ["backend", "frontend"],
    dimensions: { dataSensitivity: 30, authAuthzImpact: 25, financialBillingExposure: 20, infraSchemaMutation: 30, externalApiBlastRadius: 30 },
    whyRisky: "Changing test logic can silently reduce safety coverage.",
    whatCouldGoWrong: "Weakened assertions, missing critical test paths, broken CI.",
    recommendedAction: "Keep critical paths covered; review test-coverage delta before merge.",
  },
  {
    id: "performance",
    keyword: /\b(performance|rate|limit|throttle|latency|cache|optimize|speed|throughput)\b/i,
    title: "Performance & Rate Limiting",
    domain: "quality",
    layers: ["backend"],
    dimensions: { dataSensitivity: 30, authAuthzImpact: 30, financialBillingExposure: 20, infraSchemaMutation: 35, externalApiBlastRadius: 45 },
    whyRisky: "Rate limits and caching interact with security and cost.",
    whatCouldGoWrong: "Latency regression, rate-limit exhaustion, stale/untrusted cache.",
    recommendedAction: "Bench before/after; monitor rate-limit and latency dashboards in production.",
  },
  {
    id: "core",
    keyword: /.*/,
    title: "Core Implementation",
    domain: "general",
    layers: ["backend", "frontend"],
    dimensions: { dataSensitivity: 45, authAuthzImpact: 30, financialBillingExposure: 25, infraSchemaMutation: 45, externalApiBlastRadius: 40 },
    whyRisky: "General requirement — treated as lower-risk but still subject to policy gates.",
    whatCouldGoWrong: "Missing edge cases, incorrect behavior, partial requirements.",
    recommendedAction: "Run full unit + integration suite; verify acceptance criteria before merge.",
  },
];

function decomposeHeuristic(prompt: string): DecomposedComponent[] {
  const seen = new Set<string>();
  const components: DecomposedComponent[] = [];

  for (const t of TEMPLATES) {
    if (t.id === "core") continue; // core is the fallback, handled below
    if (!t.keyword.test(prompt)) continue;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    components.push({
      id: stableId(prompt, t.title),
      title: t.title,
      domain: t.domain,
      affectedLayers: t.layers,
      riskDimensions: t.dimensions,
      whyRisky: t.whyRisky,
      whatCouldGoWrong: t.whatCouldGoWrong,
      recommendedAction: t.recommendedAction,
    });
  }

  if (components.length === 0) {
    const core = TEMPLATES.find((t) => t.id === "core")!;
    components.push({
      id: stableId(prompt, core.title),
      title: core.title,
      domain: core.domain,
      affectedLayers: core.layers,
      riskDimensions: core.dimensions,
      whyRisky: core.whyRisky,
      whatCouldGoWrong: core.whatCouldGoWrong,
      recommendedAction: core.recommendedAction,
    });
  }

  return components.slice(0, 12);
}

// ── Public entry point ──────────────────────────────────────────────────────

export interface DecomposeOptions {
  /** Force the deterministic fallback even when OPENAI_API_KEY is set (tests, offline). */
  forceFallback?: boolean;
}

export async function decomposePrompt(
  prompt: string,
  options: DecomposeOptions = {},
): Promise<{ components: DecomposedComponent[]; source: "llm" | "fallback" }> {
  if (!options.forceFallback && process.env.OPENAI_API_KEY?.trim()) {
    try {
      const components = await decomposeViaLLM(prompt);
      if (components.length > 0) return { components, source: "llm" };
    } catch {
      // Fall through to the deterministic fallback — documented, tested.
    }
  }
  return { components: decomposeHeuristic(prompt), source: "fallback" };
}
