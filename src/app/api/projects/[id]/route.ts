// GET / DELETE /api/projects/[id] — one analyzed project (Phase 7).
//
// Access is owner-scoped: the project owner may read/delete it; a
// `security_reviewer`/`admin` may read it (they must be able to run the
// approval gate and export its audit trail); deleting is owner-only, plus
// admins. A non-owner developer gets 404 rather than 403 so project ids are
// not enumerable across accounts.

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveActor } from "@lib/auth/actor";
import { authorizeApproval, type Role } from "@lib/auth/rbac";
import { matchesOwner, serializeProject, type ProjectRecord } from "@lib/governance/projects";
import { getGovernanceRuntime, resolveProjectRepository } from "@lib/governance/runtime";
import { internalErrorResponse, jsonError } from "@lib/security/http";
import { checkRateLimit, rateLimitExceededResponse } from "@lib/security/rateLimit";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const dynamic = "force-dynamic";

const projectIdParamSchema = z.string().trim().min(1).max(200);

function canRead(actor: { id: string; email: string; role: Role }, project: ProjectRecord): boolean {
  return matchesOwner(project.ownerId, project.ownerEmail, actor) || authorizeApproval(actor.role).allowed;
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const { id: rawId } = await context.params;
  const parsedId = projectIdParamSchema.safeParse(rawId);
  if (!parsedId.success) return jsonError(400, "Invalid project id", "INVALID_INPUT");

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const runtimeState = await getGovernanceRuntime();
    const repository = resolveProjectRepository(runtimeState);
    const project = await repository.getById(parsedId.data);
    if (!project || !canRead(actor.actor, project)) {
      return jsonError(404, `Project "${parsedId.data}" was not found.`, "PROJECT_NOT_FOUND");
    }

    const entries = await runtimeState.ledger.listByProject(project.id).catch(() => []);
    return NextResponse.json(
      {
        project: serializeProject(project, entries),
        store: runtimeState.info(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return internalErrorResponse(`GET /api/projects/${parsedId.data}`, error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = await checkRateLimit(request, "tasks");
  if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit);

  const { id: rawId } = await context.params;
  const parsedId = projectIdParamSchema.safeParse(rawId);
  if (!parsedId.success) return jsonError(400, "Invalid project id", "INVALID_INPUT");

  const actor = await resolveActor(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.message, code: actor.code }, { status: actor.status });
  }

  try {
    const runtimeState = await getGovernanceRuntime();
    const repository = resolveProjectRepository(runtimeState);
    const project = await repository.getById(parsedId.data);
    if (!project) {
      return jsonError(404, `Project "${parsedId.data}" was not found.`, "PROJECT_NOT_FOUND");
    }

    const isOwner = matchesOwner(project.ownerId, project.ownerEmail, actor.actor);
    if (!isOwner && actor.actor.role !== "admin") {
      return jsonError(404, `Project "${parsedId.data}" was not found.`, "PROJECT_NOT_FOUND");
    }

    const ownerRef = isOwner
      ? { id: actor.actor.id, email: actor.actor.email }
      : { id: project.ownerId, email: project.ownerEmail ?? actor.actor.email };
    const deleted = await repository.deleteForUser(project.id, ownerRef);
    if (!deleted) {
      return jsonError(404, `Project "${parsedId.data}" was not found.`, "PROJECT_NOT_FOUND");
    }

    return NextResponse.json({ ok: true, deletedProjectId: project.id });
  } catch (error) {
    return internalErrorResponse(`DELETE /api/projects/${parsedId.data}`, error);
  }
}
