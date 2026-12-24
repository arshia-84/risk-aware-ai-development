# Task 04: Human-in-the-Loop Approval Gate & Immutable Audit Trail

## Objective
Build the governance workflow allowing authorized reviewers to inspect, approve with conditions, or reject High-Risk tasks.

## Tasks
- [ ] Build `POST /api/tasks/[id]/approve` and `POST /api/tasks/[id]/reject` endpoints:
  - Enforce `SECURITY_REVIEWER` or `ADMIN` role check.
  - Require reviewer to acknowledge at least one security control from `recommendedMitigations`.
  - Write an immutable record to `ApprovalAuditLog`.
  - On approval, automatically enqueue the task into the BullMQ `devWorker` with `approvedGuardrails` attached.
- [ ] Implement a tamper-evident hash chain (`prevHash` + `entryHash`) on `ApprovalAuditLog` for enterprise compliance demos.
- [ ] Build `GET /api/projects/[id]/audit` endpoint to export compliance reports (JSON / CSV).
