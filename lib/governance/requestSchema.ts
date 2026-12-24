// Zod contracts for the governance endpoints.
import { z } from "zod";

const mitigationSchema = z.string().trim().min(1).max(200);

export const approvalRequestBodySchema = z.object({
  /** Security controls the reviewer explicitly acknowledges (spec 04). */
  selectedMitigations: z.array(mitigationSchema).max(32).default([]),
  /** Why the decision was taken — stored verbatim in the audit ledger. */
  rationale: z.string().trim().min(1).max(4_000),
});

export type ApprovalRequestBody = z.infer<typeof approvalRequestBodySchema>;

export const rejectionRequestBodySchema = z.object({
  /** Optional for rejections: the reviewer may reject because controls are absent. */
  selectedMitigations: z.array(mitigationSchema).max(32).default([]),
  rationale: z.string().trim().min(1).max(4_000),
});

export type RejectionRequestBody = z.infer<typeof rejectionRequestBodySchema>;

export const auditFormatSchema = z.enum(["json", "csv"]);

export function parseJsonBody(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (raw.trim() === "") return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, error: "Invalid JSON body" };
  }
}

export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`);
}
