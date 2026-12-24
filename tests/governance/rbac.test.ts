import { describe, expect, it } from "vitest";
import {
  APPROVER_ROLES,
  AUDIT_EXPORT_ROLES,
  RbacError,
  ROLES,
  assertCanApprove,
  authorizeApproval,
  authorizeAuditExport,
  canApproveTasks,
  canExportAudit,
  isRole,
  normalizeRole,
} from "@lib/auth/rbac";

describe("RBAC roles", () => {
  it("exposes exactly the spec roles", () => {
    expect([...ROLES]).toEqual(["developer", "security_reviewer", "admin"]);
    expect([...APPROVER_ROLES]).toEqual(["security_reviewer", "admin"]);
    expect([...AUDIT_EXPORT_ROLES]).toEqual(["security_reviewer", "admin"]);
  });

  it("normalizes case, whitespace, dashes and underscores", () => {
    expect(normalizeRole("security_reviewer")).toBe("security_reviewer");
    expect(normalizeRole("SECURITY_REVIEWER")).toBe("security_reviewer");
    expect(normalizeRole("Security-Reviewer")).toBe("security_reviewer");
    expect(normalizeRole(" developer ")).toBe("developer");
    expect(normalizeRole("ADMIN")).toBe("admin");
  });

  it("rejects unknown or non-string roles instead of guessing", () => {
    expect(normalizeRole("superuser")).toBeNull();
    expect(normalizeRole("")).toBeNull();
    expect(normalizeRole(undefined)).toBeNull();
    expect(normalizeRole(42)).toBeNull();
    expect(isRole("root")).toBe(false);
    expect(isRole("admin")).toBe(true);
  });
});

describe("approval authorization", () => {
  it("forbids developers from approving or rejecting gated tasks", () => {
    expect(canApproveTasks("developer")).toBe(false);
    const decision = authorizeApproval("developer");
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("security_reviewer");
    expect(decision.requiredRoles).toEqual(["security_reviewer", "admin"]);
  });

  it("allows security reviewers and admins", () => {
    for (const role of ["security_reviewer", "admin"] as const) {
      expect(canApproveTasks(role)).toBe(true);
      const decision = authorizeApproval(role);
      expect(decision.allowed).toBe(true);
      expect(decision.role).toBe(role);
    }
  });

  it("throws a 403 RbacError for developers via assertCanApprove", () => {
    expect(() => assertCanApprove("developer")).toThrow(RbacError);
    try {
      assertCanApprove("developer");
    } catch (error) {
      expect(error).toBeInstanceOf(RbacError);
      const rbacError = error as RbacError;
      expect(rbacError.status).toBe(403);
      expect(rbacError.code).toBe("FORBIDDEN");
    }
    expect(() => assertCanApprove("security_reviewer")).not.toThrow();
    expect(() => assertCanApprove("admin")).not.toThrow();
  });
});

describe("audit export authorization", () => {
  it("restricts the ledger export to reviewers and admins", () => {
    expect(canExportAudit("developer")).toBe(false);
    expect(authorizeAuditExport("developer").allowed).toBe(false);
    expect(authorizeAuditExport("security_reviewer").allowed).toBe(true);
    expect(authorizeAuditExport("admin").allowed).toBe(true);
  });
});
