// Requirement decomposition — turns a natural-language prompt into atomic
// components with 5 risk dimensions.
//
// Finalization contract (see lib/ai/provider.ts):
//   * Production/dev: a REAL LLM call is required (Kaya AI by default, with
//     OpenAI/Gemini/Anthropic via AI_PROVIDER). Without a configured key this throws
//     AiNotConfiguredError (503 AI_NOT_CONFIGURED) — there is no silent
//     heuristic fallback any more.
//   * Tests only: when ALLOW_MOCK_AI=true AND NODE_ENV=test, a deterministic
//     keyword-template mock produces the same shape (source: "mock").
//
// The LLM only *decomposes* and fills dimensions/description/acceptance
// criteria — the weighted score and all policy overrides are computed
// deterministically downstream (policyEngine), never handed to the model.
//
// Structured output: the Interactions API (Gemini) has no OpenAI-style
// `response_format`, so the model is instructed in-prompt to return strict
// JSON. The response is then parsed defensively — markdown fences are stripped,
// the first JSON object/array is extracted, truncated payloads are repaired
// (closing unterminated strings/braces) as a last resort, and the result is
// validated with Zod. On parse/validation failure the call is retried ONCE
// with a repair instruction that includes the exact parse error message,
// before failing clearly with AI_REQUEST_FAILED.

import { z } from "zod";
import { AiUpstreamError, aiChatText, isMockAiEnabled } from "../ai/provider";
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

// ── LLM decomposition (required in dev/prod) ────────────────────────────────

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
  description: z.string().min(1).max(4000),
  whyRisky: z.string().min(1).max(2000),
  whatCouldGoWrong: z.string().min(1).max(2000),
  recommendedAction: z.string().min(1).max(2000),
  acceptanceCriteria: z.array(z.string().min(1).max(500)).min(1).max(12),
});

const LLM_RESPONSE_SCHEMA = z.object({
  components: z.array(LLM_COMPONENT_SCHEMA).min(1).max(12),
});

const SYSTEM_PROMPT = `You are the requirement decomposition engine for a risk-aware AI development system.
Given a natural-language prompt, decompose it into 1–12 atomic engineering components.
For each component: provide title, domain, affectedLayers, riskDimensions (0–100 each), description (what this component is and does, in prose), whyRisky, whatCouldGoWrong, recommendedAction, and acceptanceCriteria (concrete, testable criteria a coding agent must satisfy).
IMPORTANT: do NOT assign risk scores, tiers, or scores — scores are computed deterministically after you return.
For riskDimensions, assign a realistic non-zero value (10–95) to EVERY one of the five dimensions based on the component's nature. Never return all zeros — those values render the risk-breakdown chart empty. Think about which dimension is most relevant to this component and score it highest (e.g. authentication → authAuthzImpact 80–95; payments → financialBillingExposure 80–95; database/schema → dataSensitivity/infraSchemaMutation high), then score the others relative to that.
Respond with ONLY a single JSON object — the payload MUST be valid JSON — using exactly this schema:
{
  "components": [
    {
      "title": "string",
      "domain": "string",
      "affectedLayers": ["string"],
      "riskDimensions": {
        "dataSensitivity": 70,
        "authAuthzImpact": 85,
        "financialBillingExposure": 30,
        "infraSchemaMutation": 45,
        "externalApiBlastRadius": 40
      },
      "description": "string",
      "whyRisky": "string",
      "whatCouldGoWrong": "string",
      "recommendedAction": "string",
      "acceptanceCriteria": ["string"]
    }
  ]
}
No prose, no markdown fences, no trailing commas.`;

/**
 * Strips a wrapping markdown code fence (```json ... ```) when the whole
 * payload is fenced. Returns the text unchanged when it is not fenced.
 */
function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/** Returns the substring from the first `{`/`[` brace to the end, or null. */
function firstJsonCandidate(text: string): string | null {
  const startObj = text.indexOf("{");
  const startArr = text.indexOf("[");
  let start = -1;
  if (startObj !== -1 && (startArr === -1 || startObj < startArr)) start = startObj;
  else if (startArr !== -1) start = startArr;
  return start === -1 ? null : text.slice(start);
}

/**
 * Best-effort repair of a truncated JSON payload (e.g. a DeepSeek response cut
 * off by max_tokens): closes an unterminated string, drops a trailing comma,
 * and closes any unclosed braces/brackets. Returns the repaired JSON text when
 * it parses, or null when no repair yields valid JSON.
 */
export function repairJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of trimmed) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") stack.pop();
  }
  // Close an unterminated string first, otherwise drop trailing whitespace/commas.
  let repaired = inString ? `${trimmed}"` : trimmed.replace(/[\s,]+$/, "");
  // Close any unclosed braces/brackets in reverse order.
  for (let i = stack.length - 1; i >= 0; i--) {
    repaired += stack[i] === "{" ? "}" : "]";
  }
  try {
    JSON.parse(repaired);
    return repaired;
  } catch {
    return null;
  }
}

export interface JsonExtractResult {
  value: unknown | null;
  /** The exact JSON.parse error message when extraction failed. */
  error: string;
}

/**
 * Extracts the first JSON object/array from raw model output. Strips markdown
 * fences, tolerates surrounding prose, and scans for the balanced bracket
 * span (string-aware, so braces inside strings do not confuse the scan). When
 * the payload is truncated (no balanced span), a best-effort repair is
 * attempted before giving up. Returns null when no valid JSON value can be
 * recovered; the exact parse error is reported via `extractJsonWithError`.
 */
export function extractJsonValue(text: string): unknown | null {
  return extractJsonWithError(text).value;
}

export function extractJsonWithError(text: string): JsonExtractResult {
  const cleaned = stripMarkdownFences(text);
  let lastError = "";
  // Fast path: the whole payload is already JSON.
  try {
    return { value: JSON.parse(cleaned), error: "" };
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }
  const candidate = firstJsonCandidate(cleaned);
  if (candidate) {
    // Scan for the balanced bracket span (string-aware).
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (let i = 0; i < candidate.length; i++) {
      const ch = candidate[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === "{" || ch === "[") {
        stack.push(ch);
      } else if (ch === "}" || ch === "]") {
        const open = stack.pop();
        if ((ch === "}" && open !== "{") || (ch === "]" && open !== "[")) {
          return { value: null, error: lastError };
        }
        if (stack.length === 0) {
          try {
            return { value: JSON.parse(candidate.slice(0, i + 1)), error: "" };
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
        }
      }
    }
    // No balanced span: the payload may be truncated — attempt a basic repair.
    const repaired = repairJson(candidate);
    if (repaired) {
      try {
        return { value: JSON.parse(repaired), error: "" };
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
  }
  return { value: null, error: lastError };
}

/** Builds the one-shot repair instruction, including the exact parse error. */
function repairInstruction(parseError: string): string {
  const detail = parseError ? ` (parse error: ${parseError})` : "";
  return (
    `\n\nYour previous response was not valid JSON${detail}.` +
    " Reply with ONLY a single JSON object matching the required schema — " +
    "no prose, no markdown fences, no trailing commas."
  );
}

async function decomposeViaLLM(
  prompt: string,
  options: { env?: Record<string, string | undefined>; fetchFn?: typeof fetch } = {},
): Promise<DecomposedComponent[]> {
  let parseError = "";
  const attempt = async (user: string): Promise<DecomposedComponent[] | null> => {
    const content = await aiChatText({
      system: SYSTEM_PROMPT,
      user,
      jsonMode: true,
      maxTokens: 4096,
      env: options.env,
      fetchFn: options.fetchFn,
    });
    const { value, error } = extractJsonWithError(content);
    if (value === null) {
      parseError = error;
      return null;
    }
    const parsed = LLM_RESPONSE_SCHEMA.safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      parseError = issue ? `schema validation failed: ${issue.message}` : "schema validation failed";
      return null;
    }
    return parsed.data.components.map((c) => ({ ...c, id: stableId(prompt, c.title) }));
  };

  const first = await attempt(prompt);
  if (first) return first;
  // One repair retry — with the exact parse error — before failing clearly.
  const second = await attempt(`${prompt}${repairInstruction(parseError)}`);
  if (second) return second;
  throw new AiUpstreamError(
    "AI provider returned invalid decomposition JSON after one repair retry",
    "AI_REQUEST_FAILED",
  );
}

// ── Deterministic TEST-ONLY mock decomposition ──────────────────────────────
// Honoured only when ALLOW_MOCK_AI=true AND NODE_ENV=test (lib/ai/provider.ts).
// Never reachable in dev/production.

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

function decomposeMock(prompt: string): DecomposedComponent[] {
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
      description: `${t.title}: ${t.recommendedAction}`,
      acceptanceCriteria: [
        t.recommendedAction,
        "Automated tests cover this component and pass in CI.",
        "No secrets, credentials, or tokens are committed or logged.",
      ],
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
      description: `${core.title}: ${core.recommendedAction}`,
      acceptanceCriteria: [
        core.recommendedAction,
        "Automated tests cover this component and pass in CI.",
      ],
    });
  }

  return components.slice(0, 12);
}

// ── Public entry point ──────────────────────────────────────────────────────

export interface DecomposeOptions {
  env?: Record<string, string | undefined>;
  /** Injectable fetch for tests that exercise the real LLM path. */
  fetchFn?: typeof fetch;
}

/**
 * Decomposes a prompt into risk components.
 *
 * - Test mock (ALLOW_MOCK_AI=true AND NODE_ENV=test): deterministic templates,
 *   `source: "mock"`.
 * - Otherwise: a real LLM call through the configured provider. Throws
 *   AiNotConfiguredError (503 AI_NOT_CONFIGURED) when no key is configured and
 *   AiUpstreamError (502) when the provider call fails — never a silent
 *   heuristic fallback.
 *
 * Ids are deterministic: stableId(prompt, title) — the persistence layer
 * suffixes them per request (see analyzeEndpoint.withPersistedIds).
 */
export async function decomposePrompt(
  prompt: string,
  options: DecomposeOptions = {},
): Promise<{ components: DecomposedComponent[]; source: "llm" | "mock" }> {
  const env = options.env ?? process.env;
  if (isMockAiEnabled(env)) {
    return { components: decomposeMock(prompt), source: "mock" };
  }
  const components = await decomposeViaLLM(prompt, { env, fetchFn: options.fetchFn });
  return { components, source: "llm" };
}
