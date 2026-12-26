// GET /api/projects/[id]/audit — compliance export (spec 04).
//
// Returns the project's approval decisions in chain order, plus a chain
// verification result (self-integrity of the slice and linkage across the whole
// ledger).
//
//   ?format=json (default) | csv
//   Accept: text/csv also selects CSV.
//
// Authorization (Phase 7): `security_reviewer`/`admin` may export any
// project's ledger; a developer may export only their OWN project's ledger
// ("scoped to the project owner"). The trail contains reviewer identities
// and security posture, so non-owner developers still get 403. All roles
// authenticate first, so an anonymous caller gets 401 rather than 403.
// Projects with no owner record (legacy demo catalog) fall back to the role
// check alone, preserving the Phase 3–6 behaviour.

import { NextResponse } from "next/server";
import { resolveActor } from "@lib/auth/actor";
import { authorizeAuditExport } from "@lib/auth/rbac";
import { auditReportToCsv, buildAuditReport } from "@lib/governance/auditReport";
import { matchesOwner } from "@lib/governance/projects";
import { auditFormatSchema } from "@lib/governance/requestSchema";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";
import { z } from "zod";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

export const dynamic = "force-dynamic";

const projectIdParamSchema = z.string().trim().min(1).max(200);

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "audit");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const { id: rawId } = await context.params;
  const parsedId = projectIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    return jsonError(400, "Invalid project id", "INVALID_INPUT");
  }
  const id = parsedId.data;

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  const runtime = await getGovernanceRuntime();
  const project = await resolveProjectRepository(runtime)
    .getById(id)
    .catch(() => null);
  const isProjectOwner = project
    ? matchesOwner(project.ownerId, project.ownerEmail, { id: actor.actor.id, email: actor.actor.email })
    : false;

  const authorization = authorizeAuditExport(actor.actor.role);
  if (!authorization.allowed && !isProjectOwner) {
    return NextResponse.json(
      { error: authorization.reason, code: "FORBIDDEN", requiredRoles: authorization.requiredRoles },
      { status: 403 },
    );
  }

  const url = new URL(request.url);
  const requestedFormat = url.searchParams.get("format");
  const format =
    requestedFormat ??
    (request.headers.get("accept")?.includes("text/csv") ? "csv" : "json");
  const parsedFormat = auditFormatSchema.safeParse(format);
  if (!parsedFormat.success) {
    return NextResponse.json({ error: "format must be json or csv" }, { status: 400 });
  }

  try {
    const entries = await runtime.ledger.listByProject(id);
    const allEntries = await runtime.ledger.list();
    const report = buildAuditReport({
      projectId: id,
      entries,
      allEntries,
      store: runtime.ledger.info,
    });

    if (parsedFormat.data === "csv") {
      return new NextResponse(auditReportToCsv(report.entries), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="audit-${id.replace(/[^A-Za-z0-9._-]/g, "_")}.csv"`,
          "Cache-Control": "no-store",
          "X-Audit-Chain-Verified": String(report.chain.verified),
          "X-Audit-Chain-Head": report.chain.headHash,
        },
      });
    }

    return NextResponse.json(
      {
        projectId: report.projectId,
        generatedAt: report.generatedAt,
        store: report.store,
        chain: report.chain,
        entries: report.entries,
        exportedBy: { email: actor.actor.email, role: actor.actor.role },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: "Unable to read the audit ledger",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
