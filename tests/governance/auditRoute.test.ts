import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedOut } from "../auth/testSession";
import { GET as auditRoute } from "@/app/api/projects/[id]/audit/route";
import { InMemoryAuditLedgerStore, cloneEntry } from "@lib/audit/store";
import type { AuditEntry } from "@lib/audit/types";
import { resetGovernanceRuntime, setGovernanceRuntime, type GovernanceRuntime } from "@lib/governance/runtime";
import { chainDrafts, createTestRuntime, getRequest, makeDraft, taskParams } from "./helpers";
import { sessionHeaders } from "../auth/testSession";

vi.mock("@lib/auth/session", () => ({ readSessionActor: vi.fn(async () => null) }));

let runtime: GovernanceRuntime;

function runtimeWith(entries: AuditEntry[]): GovernanceRuntime {
  const ledger = new InMemoryAuditLedgerStore(entries);
  const base = createTestRuntime();
  return {
    ...base,
    ledger,
    info: () => ({ mode: "local-memory", ledger: ledger.info, taskSource: "local-registry", note: "test runtime" }),
  };
}

beforeEach(() => {
  signedOut();
  runtime = runtimeWith([]);
  setGovernanceRuntime(runtime);
});

afterEach(async () => {
  await resetGovernanceRuntime();
});

function auditUrl(projectId: string, query = ""): string {
  return `http://localhost/api/projects/${projectId}/audit${query}`;
}

const SEEDED = chainDrafts([
  makeDraft({
    projectId: "demo-project",
    taskId: "authentication",
    rationale: 'Reviewed "session", cookies and MFA with the platform team.',
  }),
  makeDraft({ projectId: "demo-project", taskId: "payment-integration", rationale: "HMAC + idempotency verified." }),
  makeDraft({ projectId: "other-project", taskId: "billing", rationale: "Other project decision." }),
]);

describe("GET /api/projects/[id]/audit", () => {
  it("requires an authenticated actor", async () => {
    const response = await auditRoute(getRequest(auditUrl("demo-project")), taskParams("demo-project"));
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("UNAUTHENTICATED");
  });

  it("forbids developers from exporting the ledger", async () => {
    const response = await auditRoute(
      getRequest(auditUrl("demo-project"), sessionHeaders("developer")),
      taskParams("demo-project"),
    );
    expect(response.status).toBe(403);
    const json = await response.json();
    expect(json.code).toBe("FORBIDDEN");
    expect(json.requiredRoles).toEqual(["security_reviewer", "admin"]);
  });

  it("returns the project slice as JSON with a verified chain", async () => {
    setGovernanceRuntime(runtimeWith(SEEDED));
    const response = await auditRoute(
      getRequest(auditUrl("demo-project"), sessionHeaders("security_reviewer")),
      taskParams("demo-project"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const json = await response.json();
    expect(json.projectId).toBe("demo-project");
    expect(json.entries).toHaveLength(2);
    expect(json.entries.map((entry: AuditEntry) => entry.taskId)).toEqual(["authentication", "payment-integration"]);
    expect(json.chain.verified).toBe(true);
    expect(json.chain.checked).toBe(2);
    expect(json.chain.algorithm).toBe("sha256");
    expect(json.chain.globalChain.verified).toBe(true);
    expect(json.chain.globalChain.checked).toBe(3);
    expect(json.store.kind).toBe("memory");
    expect(json.exportedBy.role).toBe("security_reviewer");
  });

  it("returns an empty, still-valid report for a project without decisions", async () => {
    setGovernanceRuntime(runtimeWith(SEEDED));
    const response = await auditRoute(
      getRequest(auditUrl("unknown-project"), sessionHeaders("admin")),
      taskParams("unknown-project"),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.entries).toEqual([]);
    expect(json.chain.verified).toBe(true);
    expect(json.chain.checked).toBe(0);
  });

  it("exports CSV with escaping and chain headers", async () => {
    setGovernanceRuntime(runtimeWith(SEEDED));
    const response = await auditRoute(
      getRequest(auditUrl("demo-project", "?format=csv"), sessionHeaders("security_reviewer")),
      taskParams("demo-project"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain("audit-demo-project.csv");
    expect(response.headers.get("x-audit-chain-verified")).toBe("true");

    const csv = await response.text();
    const rows = csv.trimEnd().split("\r\n");
    expect(rows).toHaveLength(3); // header + 2 decisions
    expect(rows[0]).toContain("entryId,createdAt,projectId,taskId,taskTitle");
    expect(rows[0]).toContain("prevHash,entryHash");
    expect(rows[1]).toContain("authentication");
    // Quotes and commas inside the rationale are escaped per RFC 4180.
    expect(rows[1]).toContain('"Reviewed ""session"", cookies and MFA with the platform team."');
    expect(rows[2]).toContain("payment-integration");
  });

  it("selects CSV through the Accept header too", async () => {
    setGovernanceRuntime(runtimeWith(SEEDED));
    const response = await auditRoute(
      getRequest(auditUrl("demo-project"), { ...sessionHeaders("admin"), accept: "text/csv" }),
      taskParams("demo-project"),
    );
    expect(response.headers.get("content-type")).toContain("text/csv");
  });

  it("rejects an unsupported format", async () => {
    const response = await auditRoute(
      getRequest(auditUrl("demo-project", "?format=xml"), sessionHeaders("admin")),
      taskParams("demo-project"),
    );
    expect(response.status).toBe(400);
  });

  it("reports tampering instead of hiding it", async () => {
    const tampered = SEEDED.map(cloneEntry);
    tampered[0] = { ...tampered[0], decision: "REJECTED" };
    setGovernanceRuntime(runtimeWith(tampered));

    const response = await auditRoute(
      getRequest(auditUrl("demo-project"), sessionHeaders("security_reviewer")),
      taskParams("demo-project"),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.chain.verified).toBe(false);
    expect(json.chain.break.reason).toBe("hash_mismatch");
    expect(json.chain.break.index).toBe(0);

    const csv = await auditRoute(
      getRequest(auditUrl("demo-project", "?format=csv"), sessionHeaders("security_reviewer")),
      taskParams("demo-project"),
    );
    expect(csv.headers.get("x-audit-chain-verified")).toBe("false");
  });

  it("surfaces a corrupt ledger as a 500 error", async () => {
    const base = createTestRuntime();
    setGovernanceRuntime({
      ...base,
      ledger: {
        ...base.ledger,
        async listByProject() {
          throw new Error("Audit ledger at .governance/audit-ledger.json is not valid JSON");
        },
      },
    });

    const response = await auditRoute(
      getRequest(auditUrl("demo-project"), sessionHeaders("admin")),
      taskParams("demo-project"),
    );
    expect(response.status).toBe(500);
    expect((await response.json()).detail).toContain("not valid JSON");
  });
});
