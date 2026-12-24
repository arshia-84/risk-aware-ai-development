// Role-based access control for the governance surface (spec 01 + 04).
//
// The three roles mirror the Prisma `Role` enum exactly (lower_snake_case):
//
//   developer | security_reviewer | admin
//
// Only `security_reviewer` and `admin` may decide on gated tasks or export the
// audit ledger. Every check in this module is pure and server-side: route
// handlers call `authorizeApproval` / `authorizeAuditExport` with the *resolved*
// role (never a role the client merely claims) and deny by default.

export const ROLES = ["developer", "security_reviewer", "admin"] as const;

export type Role = (typeof ROLES)[number];

/** Roles allowed to approve/reject a gated task (spec 04). */
export const APPROVER_ROLES: readonly Role[] = ["security_reviewer", "admin"];

/** Roles allowed to read/export an approval audit ledger. */
export const AUDIT_EXPORT_ROLES: readonly Role[] = ["security_reviewer", "admin"];

export interface AuthorizationDecision {
  allowed: boolean;
  role: Role;
  reason: string;
  requiredRoles: readonly Role[];
}

export class RbacError extends Error {
  readonly status = 403;
  readonly code = "FORBIDDEN";
  readonly role: Role;

  constructor(decision: AuthorizationDecision) {
    super(decision.reason);
    this.name = "RbacError";
    this.role = decision.role;
  }
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/**
 * Accepts `security_reviewer`, `SECURITY_REVIEWER`, `Security-Reviewer`, etc.
 * Returns `null` for anything that is not a known role so callers fail closed.
 */
export function normalizeRole(value: unknown): Role | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return isRole(normalized) ? normalized : null;
}

export function canApproveTasks(role: Role): boolean {
  return APPROVER_ROLES.includes(role);
}

export function canExportAudit(role: Role): boolean {
  return AUDIT_EXPORT_ROLES.includes(role);
}

function decision(role: Role, allowed: boolean, action: string, requiredRoles: readonly Role[]): AuthorizationDecision {
  if (allowed) {
    return { allowed: true, role, reason: `Role "${role}" may ${action}.`, requiredRoles };
  }
  return {
    allowed: false,
    role,
    reason: `Role "${role}" may not ${action}; requires one of: ${requiredRoles.join(", ")}.`,
    requiredRoles,
  };
}

/** Server-side gate for `POST /api/tasks/[id]/approve` and `/reject`. */
export function authorizeApproval(role: Role): AuthorizationDecision {
  return decision(role, canApproveTasks(role), "approve or reject a gated task", APPROVER_ROLES);
}

/** Server-side gate for `GET /api/projects/[id]/audit`. */
export function authorizeAuditExport(role: Role): AuthorizationDecision {
  return decision(role, canExportAudit(role), "read the approval audit ledger", AUDIT_EXPORT_ROLES);
}

/** Throws `RbacError` (HTTP 403) when the role may not decide on gated tasks. */
export function assertCanApprove(role: Role): void {
  const result = authorizeApproval(role);
  if (!result.allowed) throw new RbacError(result);
}
