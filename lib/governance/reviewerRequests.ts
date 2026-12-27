// Security-reviewer request workflow (Phase P2).
//
// A developer (requester) names a security reviewer/admin by their unique
// `@username` and sends a short message. The request lands in that reviewer's
// inbox (`PENDING`); accepting makes them the project's *designated approver*
// for HIGH-risk tasks (enforced in `approvalService.recordDecision`), while
// rejecting/cancelling is visible to the requester on the project page.
//
// Persistence mirrors the rest of the governance layer: a Prisma repository
// (structural client, `ReviewRequest`/`Notification` tables) and a local
// in-memory/file-less repository for no-DB mode and tests. Both share the
// `ReviewerRequestRepository` interface, so the route handlers and the
// approval gate never care which store answered. Every mutation also writes
// a lightweight `Notification` row for the other party (best-effort: a
// missing notification delegate never fails the request itself).

import { randomHex } from "../crypto/randomHex";
import type { Actor } from "../auth/actor";
import { normalizeRole, type Role } from "../auth/rbac";
import { normalizeUsername } from "../auth/validation";
import { matchesOwner } from "./projects";

export const REVIEW_REQUEST_STATUSES = ["PENDING", "ACCEPTED", "REJECTED", "CANCELLED"] as const;
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number];

export const NOTIFICATION_KINDS = [
  "REVIEW_REQUEST_RECEIVED",
  "REVIEW_REQUEST_ACCEPTED",
  "REVIEW_REQUEST_REJECTED",
  "REVIEW_REQUEST_CANCELLED",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const REVIEW_MESSAGE_MAX_LENGTH = 1_000;

export interface ReviewRequestRecord {
  id: string;
  projectId: string;
  projectName: string | null;
  requesterId: string;
  requesterUsername: string | null;
  requesterEmail: string | null;
  /** `null` until the addressed reviewer responds (stamped on accept/reject). */
  reviewerId: string | null;
  reviewerUsername: string;
  reviewerEmail: string | null;
  /**
   * Phase P4: role of the addressed reviewer when known. A `developer` may be
   * requested too — they must opt in (`User.availableAsReviewer`) to accept.
   */
  reviewerRole: Role | null;
  message: string | null;
  status: ReviewRequestStatus;
  createdAt: string;
  respondedAt: string | null;
}

export interface ReviewerUserRef {
  id: string;
  email: string;
  username: string | null;
  name?: string | null;
  role: Role;
  /**
   * Phase P4: `User.availableAsReviewer`. Security reviewers/admins can always
   * act as the designated reviewer; a developer needs this explicit opt-in.
   */
  availableAsReviewer?: boolean;
}

export interface ReviewProjectRef {
  id: string;
  name: string;
  ownerId: string;
  ownerEmail?: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  kind: NotificationKind;
  reviewRequestId: string | null;
  title: string;
  body: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface CreateReviewRequestData {
  projectId: string;
  requesterId: string;
  requesterUsername?: string | null;
  requesterEmail?: string | null;
  reviewerUsername: string;
  message?: string | null;
  /** Internal: self-designation ("I will handle approvals myself") starts ACCEPTED. */
  status?: ReviewRequestStatus;
  reviewerId?: string | null;
  respondedAt?: string | null;
  /**
   * Phase P4: role of the addressed reviewer, stored only by repositories that
   * keep it locally (the database derives it from the `ReviewRequest.reviewer`
   * relation). Lets the UI say "developer reviewer accepted".
   */
  reviewerRole?: Role | null;
}

export interface ListReviewRequestsFilter {
  projectId?: string;
  requesterId?: string;
  reviewerUsername?: string;
  reviewerId?: string;
  status?: ReviewRequestStatus;
  statuses?: readonly ReviewRequestStatus[];
}

export interface ReviewerRequestRepository {
  readonly kind: "database" | "local";
  findUserByUsername(username: string): Promise<ReviewerUserRef | null>;
  findUserByEmail(email: string): Promise<ReviewerUserRef | null>;
  findProject(projectId: string): Promise<ReviewProjectRef | null>;
  createRequest(data: CreateReviewRequestData): Promise<ReviewRequestRecord>;
  findRequestById(id: string): Promise<ReviewRequestRecord | null>;
  listRequests(filter: ListReviewRequestsFilter): Promise<ReviewRequestRecord[]>;
  updateRequest(
    id: string,
    patch: { status?: ReviewRequestStatus; reviewerId?: string | null; respondedAt?: string | null },
  ): Promise<ReviewRequestRecord | null>;
  createNotification(data: {
    userId: string;
    kind: NotificationKind;
    reviewRequestId?: string | null;
    title: string;
    body?: string | null;
  }): Promise<NotificationRecord | null>;
  countUnreadNotifications(userId: string, kinds?: readonly NotificationKind[]): Promise<number>;
  markNotificationsRead(userId: string): Promise<number>;
}

// ---------------------------------------------------------------------------
// Shared service logic (pure orchestration over the repository)
// ---------------------------------------------------------------------------

export interface ReviewerRequestDeps {
  requests: ReviewerRequestRepository;
  now?: () => Date;
  /**
   * Phase P4: persists `User.availableAsReviewer = true` when a reviewer
   * accepts after ticking the opt-in checkbox (a developer MUST tick it).
   * Best-effort: a failure never fails the accept itself.
   */
  setUserAvailableAsReviewer?: (userId: string, available: boolean) => Promise<unknown>;
}

export type ReviewerRequestOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 403 | 404 | 409; code: string; message: string };

function failure(status: 400 | 403 | 404 | 409, code: string, message: string): ReviewerRequestOutcome<never> {
  return { ok: false, status, code, message };
}

export function isReviewRequestStatus(value: unknown): value is ReviewRequestStatus {
  return typeof value === "string" && (REVIEW_REQUEST_STATUSES as readonly string[]).includes(value);
}

export function actorUsernameOf(actor: Actor, user: ReviewerUserRef | null): string | null {
  if (actor.username) return normalizeUsername(actor.username);
  return user?.username ? normalizeUsername(user.username) : null;
}

/** Resolves the actor's unique username (session claim first, store second). */
export async function resolveActorUsername(actor: Actor, deps: ReviewerRequestDeps): Promise<string | null> {
  if (actor.username) return normalizeUsername(actor.username);
  const byEmail = await deps.requests.findUserByEmail(actor.email).catch(() => null);
  return byEmail?.username ? normalizeUsername(byEmail.username) : null;
}

async function notifyBestEffort(deps: ReviewerRequestDeps, data: Parameters<ReviewerRequestRepository["createNotification"]>[0]): Promise<void> {
  try {
    await deps.requests.createNotification(data);
  } catch {
    // Notifications are a courtesy layer over the request itself; never fail
    // the underlying mutation because the notification write failed.
  }
}

/**
 * Phase P4: records the reviewer opt-in. Optional dependency, so a missing
 * profile store (no database) never blocks an accept — the accepted request
 * itself is the authoritative consent for that project either way.
 */
async function setAvailabilityBestEffort(deps: ReviewerRequestDeps, userId: string, available: boolean): Promise<void> {
  if (!deps.setUserAvailableAsReviewer) return;
  try {
    await deps.setUserAvailableAsReviewer(userId, available);
  } catch {
    // Best-effort: the accept stands even if the flag could not be written.
  }
}

export async function createReviewRequest(
  input: { actor: Actor; projectId: string; reviewerUsername: string; message?: string | null },
  deps: ReviewerRequestDeps,
): Promise<
  ReviewerRequestOutcome<{
    request: ReviewRequestRecord;
    selfDesignated: boolean;
    /** Phase P4: role of the addressed user (the UI explains the opt-in for developers). */
    reviewerRole: Role;
    reviewerAvailableAsReviewer: boolean;
  }>
> {
  const now = deps.now ?? (() => new Date());
  const reviewerUsername = normalizeUsername(input.reviewerUsername ?? "");
  const message = input.message?.trim() ? input.message.trim() : null;

  if (!reviewerUsername) {
    return failure(400, "INVALID_INPUT", "Enter the security reviewer's username (without the @).");
  }
  if (message && message.length > REVIEW_MESSAGE_MAX_LENGTH) {
    return failure(400, "INVALID_INPUT", `The message must be at most ${REVIEW_MESSAGE_MAX_LENGTH} characters.`);
  }

  const project = await deps.requests.findProject(input.projectId).catch(() => null);
  if (!project) {
    return failure(404, "PROJECT_NOT_FOUND", `Project "${input.projectId}" was not found.`);
  }
  const isOwner = matchesOwner(project.ownerId, project.ownerEmail, { id: input.actor.id, email: input.actor.email });
  if (!isOwner && input.actor.role !== "admin") {
    // 404 (not 403) so project ids stay unenumerable across accounts.
    return failure(404, "PROJECT_NOT_FOUND", `Project "${input.projectId}" was not found.`);
  }

  const reviewer = await deps.requests.findUserByUsername(reviewerUsername).catch(() => null);
  if (!reviewer) {
    return failure(
      403,
      "REVIEWER_NOT_FOUND",
      `No user named "@${reviewerUsername}" exists. Ask them for the exact username they signed up with.`,
    );
  }
  // Phase P4: any existing user may be asked. Security reviewers and admins can
  // accept right away; a developer must tick the opt-in checkbox ("I agree to
  // act as security reviewer for this project") before they can accept.

  const actorUser = await deps.requests.findUserByEmail(input.actor.email).catch(() => null);
  const requesterUsername = actorUsernameOf(input.actor, actorUser);
  const selfDesignated = Boolean(requesterUsername) && requesterUsername === reviewerUsername;
  // Self-designation ("I will handle approvals myself") is the project owner's
  // decision: any signed-in user — including a developer — may name themselves
  // as the designated approver for their own project. The act of choosing this
  // option is the explicit consent (mirroring the opt-in checkbox a developer
  // ticks when accepting a request addressed to them), so it starts ACCEPTED
  // and skips the request/accept round-trip. The approval service still
  // enforces the HIGH-risk gate per project: only the designated reviewer (or
  // an admin) may decide HIGH-risk tasks.

  const existing = await deps.requests.listRequests({ projectId: project.id });
  const pending = existing.find((r) => r.status === "PENDING");
  if (pending) {
    return failure(
      409,
      "REVIEW_REQUEST_PENDING",
      `A request to @${pending.reviewerUsername} is already waiting for a response. Cancel it from the project page before asking someone else.`,
    );
  }
  const accepted = [...existing]
    .filter((r) => r.status === "ACCEPTED")
    .sort((a, b) => String(b.respondedAt ?? b.createdAt).localeCompare(String(a.respondedAt ?? a.createdAt)))[0];
  if (accepted && !(selfDesignated && accepted.reviewerUsername === reviewerUsername)) {
    return failure(
      409,
      "REVIEWER_ALREADY_ACCEPTED",
      `@${accepted.reviewerUsername} has already accepted as this project's designated reviewer.`,
    );
  }

  const respondedAt = selfDesignated ? now().toISOString() : null;
  const request = await deps.requests.createRequest({
    projectId: project.id,
    requesterId: input.actor.id,
    requesterUsername,
    requesterEmail: input.actor.email,
    reviewerUsername,
    message,
    reviewerRole: reviewer.role,
    ...(selfDesignated ? { status: "ACCEPTED" as const, reviewerId: input.actor.id, respondedAt } : {}),
  });

  if (!selfDesignated) {
    await notifyBestEffort(deps, {
      userId: reviewer.id,
      kind: "REVIEW_REQUEST_RECEIVED",
      reviewRequestId: request.id,
      title: "Security review requested",
      body: `${requesterUsername ? `@${requesterUsername} ` : ""}asked you to review "${project.name}".`,
    });
  }

  return {
    ok: true,
    value: {
      request,
      selfDesignated,
      reviewerRole: reviewer.role,
      reviewerAvailableAsReviewer: reviewer.availableAsReviewer === true,
    },
  };
}

export async function respondToReviewRequest(
  input: { actor: Actor; requestId: string; decision: "ACCEPTED" | "REJECTED"; optIn?: boolean },
  deps: ReviewerRequestDeps,
): Promise<ReviewerRequestOutcome<{ request: ReviewRequestRecord; reviewerOptedIn: boolean }>> {
  const now = deps.now ?? (() => new Date());
  const request = await deps.requests.findRequestById(input.requestId).catch(() => null);
  if (!request) {
    return failure(404, "REVIEW_REQUEST_NOT_FOUND", `Review request "${input.requestId}" was not found.`);
  }

  // Phase P4: any role may respond — but only the user the request is
  // addressed to. Matching prefers the stamped `reviewerId` and falls back to
  // the historical `reviewerUsername` snapshot.
  const actorUsername = await resolveActorUsername(input.actor, deps);
  const addressedById = Boolean(request.reviewerId) && request.reviewerId === input.actor.id;
  const addressedByUsername =
    Boolean(actorUsername) && actorUsername === normalizeUsername(request.reviewerUsername);
  if (!addressedById && !addressedByUsername) {
    return failure(403, "FORBIDDEN", `This review request is addressed to @${request.reviewerUsername}, not to you.`);
  }

  const optedIn = input.optIn === true;
  if (input.decision === "ACCEPTED" && input.actor.role === "developer" && !optedIn) {
    return failure(
      403,
      "REVIEWER_OPT_IN_REQUIRED",
      "A developer must tick “I agree to act as security reviewer for this project” before accepting a review request.",
    );
  }

  if (request.status !== "PENDING") {
    return failure(409, "REQUEST_ALREADY_RESPONDED", `This request was already ${request.status.toLowerCase()}.`);
  }

  const respondedAt = now().toISOString();
  const updated =
    (await deps.requests.updateRequest(request.id, {
      status: input.decision,
      reviewerId: input.actor.id,
      respondedAt,
    })) ?? { ...request, status: input.decision, reviewerId: input.actor.id, respondedAt };

  const reviewerOptedIn = input.decision === "ACCEPTED" && optedIn;

  if (input.decision === "ACCEPTED") {
    // One designated approver at a time: any other still-pending ask for the
    // same project is cancelled when this one is accepted.
    const others = await deps.requests
      .listRequests({ projectId: request.projectId, status: "PENDING" })
      .catch(() => [] as ReviewRequestRecord[]);
    for (const other of others) {
      if (other.id !== request.id) {
        await deps.requests.updateRequest(other.id, { status: "CANCELLED", respondedAt }).catch(() => null);
      }
    }
    // Phase P4: ticking the opt-in checkbox persists `availableAsReviewer`.
    if (optedIn) await setAvailabilityBestEffort(deps, input.actor.id, true);
  }

  await notifyBestEffort(deps, {
    userId: request.requesterId,
    kind: input.decision === "ACCEPTED" ? "REVIEW_REQUEST_ACCEPTED" : "REVIEW_REQUEST_REJECTED",
    reviewRequestId: request.id,
    title: input.decision === "ACCEPTED" ? "Security reviewer accepted" : "Security reviewer declined",
    body:
      input.decision === "ACCEPTED"
        ? `@${request.reviewerUsername} accepted as the designated reviewer for "${request.projectName ?? request.projectId}".`
        : `@${request.reviewerUsername} declined to review "${request.projectName ?? request.projectId}".`,
  });

  return { ok: true, value: { request: updated, reviewerOptedIn } };
}

export async function cancelReviewRequest(
  input: { actor: Actor; requestId: string },
  deps: ReviewerRequestDeps,
): Promise<ReviewerRequestOutcome<{ request: ReviewRequestRecord }>> {
  const now = deps.now ?? (() => new Date());
  const request = await deps.requests.findRequestById(input.requestId).catch(() => null);
  if (!request) {
    return failure(404, "REVIEW_REQUEST_NOT_FOUND", `Review request "${input.requestId}" was not found.`);
  }

  const isRequester =
    request.requesterId === input.actor.id ||
    (Boolean(request.requesterEmail) &&
      request.requesterEmail!.trim().toLowerCase() === input.actor.email.trim().toLowerCase());
  if (!isRequester && input.actor.role !== "admin") {
    return failure(403, "FORBIDDEN", "Only the person who sent this request can cancel it.");
  }
  if (request.status !== "PENDING") {
    return failure(409, "REQUEST_ALREADY_RESPONDED", `This request was already ${request.status.toLowerCase()} and can no longer be cancelled.`);
  }

  const respondedAt = now().toISOString();
  const updated =
    (await deps.requests.updateRequest(request.id, { status: "CANCELLED", respondedAt })) ?? {
      ...request,
      status: "CANCELLED" as const,
      respondedAt,
    };

  const reviewer = await deps.requests.findUserByUsername(request.reviewerUsername).catch(() => null);
  if (reviewer && reviewer.id !== input.actor.id) {
    await notifyBestEffort(deps, {
      userId: reviewer.id,
      kind: "REVIEW_REQUEST_CANCELLED",
      reviewRequestId: request.id,
      title: "Security review request cancelled",
      body: `The request for "${request.projectName ?? request.projectId}" was cancelled by the requester.`,
    });
  }

  return { ok: true, value: { request: updated } };
}

/** The project's ACCEPTED reviewer (if any) — the designated HIGH-risk approver. */
export async function findDesignatedReviewer(
  repo: ReviewerRequestRepository,
  projectId: string,
): Promise<{ reviewerId: string | null; reviewerUsername: string; reviewerEmail: string | null } | null> {
  const accepted = await repo.listRequests({ projectId, status: "ACCEPTED" }).catch(() => [] as ReviewRequestRecord[]);
  if (accepted.length === 0) return null;
  const latest = [...accepted].sort((a, b) =>
    String(b.respondedAt ?? b.createdAt).localeCompare(String(a.respondedAt ?? a.createdAt)),
  )[0];
  return { reviewerId: latest.reviewerId, reviewerUsername: latest.reviewerUsername, reviewerEmail: latest.reviewerEmail };
}

/** Latest request of any status for a project (drives the project-page status line). */
export async function latestRequestForProject(
  repo: ReviewerRequestRepository,
  projectId: string,
): Promise<ReviewRequestRecord | null> {
  const all = await repo.listRequests({ projectId }).catch(() => [] as ReviewRequestRecord[]);
  if (all.length === 0) return null;
  return [...all].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
}

/**
 * Phase P4: inbox rows addressed to one actor.
 *
 * A PENDING request has no `reviewerId` yet, so it can only be matched by the
 * `reviewerUsername` snapshot. Answered rows DO carry `reviewerId`, so they are
 * matched by id first — renaming a user therefore never loses their history
 * (`reviewerUsername` stays as the historical, immutable snapshot).
 */
export async function listRequestsForReviewer(
  repo: ReviewerRequestRepository,
  actor: Actor,
  statuses: readonly ReviewRequestStatus[],
): Promise<ReviewRequestRecord[]> {
  const wantsPendingish = statuses.some((status) => status === "PENDING" || status === "CANCELLED");
  const wantsAnswered = statuses.some((status) => status === "ACCEPTED" || status === "REJECTED");
  const rows = new Map<string, ReviewRequestRecord>();

  if (wantsPendingish) {
    const username = await resolveActorUsername(actor, { requests: repo }).catch(() => actor.username ?? null);
    if (username) {
      for (const row of await repo.listRequests({ reviewerUsername: username, statuses }).catch(() => [])) {
        rows.set(row.id, row);
      }
    }
  }
  if (wantsAnswered) {
    for (const row of await repo.listRequests({ reviewerId: actor.id, statuses }).catch(() => [])) {
      rows.set(row.id, row);
    }
  }
  return [...rows.values()].sort((a, b) =>
    String(b.respondedAt ?? b.createdAt).localeCompare(String(a.respondedAt ?? a.createdAt)),
  );
}

export interface ReviewerInboxCounts {
  username: string | null;
  pendingForMe: number;
  respondedForMe: number;
  unreadNotifications: number;
  /** Nav badge: actionable pending asks + unread accept/reject responses to my asks. */
  badgeCount: number;
}

export async function reviewerInboxCounts(repo: ReviewerRequestRepository, actor: Actor): Promise<ReviewerInboxCounts> {
  const username = await resolveActorUsername(actor, { requests: repo }).catch(() => actor.username ?? null);
  const pending = username ? await repo.listRequests({ reviewerUsername: username, status: "PENDING" }).catch(() => []) : [];
  const responded = await repo
    .listRequests({ requesterId: actor.id, statuses: ["ACCEPTED", "REJECTED"] })
    .catch(() => [] as ReviewRequestRecord[]);
  const unreadNotifications = await repo.countUnreadNotifications(actor.id).catch(() => 0);
  const unreadResponses = await repo
    .countUnreadNotifications(actor.id, ["REVIEW_REQUEST_ACCEPTED", "REVIEW_REQUEST_REJECTED"])
    .catch(() => 0);
  return {
    username,
    pendingForMe: pending.length,
    respondedForMe: responded.length,
    unreadNotifications,
    badgeCount: pending.length + unreadResponses,
  };
}

/** Human-readable project-page status for the latest request. */
export function describeReviewerStatus(request: ReviewRequestRecord | null): string {
  if (!request) return "No security reviewer requested yet.";
  switch (request.status) {
    case "PENDING":
      return `Waiting for @${request.reviewerUsername} to respond.`;
    case "ACCEPTED":
      return request.reviewerRole === "developer"
        ? `Accepted by @${request.reviewerUsername} — developer reviewer accepted as the designated approver for this project.`
        : `Accepted by @${request.reviewerUsername} — your designated security reviewer.`;
    case "REJECTED":
      return `Rejected by @${request.reviewerUsername}. You can ask another reviewer below.`;
    case "CANCELLED":
      return `Request to @${request.reviewerUsername} was cancelled.`;
  }
}

// ---------------------------------------------------------------------------
// Prisma repository (structural client, like lib/audit/prismaStore.ts)
// ---------------------------------------------------------------------------

interface PrismaDelegate {
  create(args: Record<string, unknown>): Promise<unknown>;
  findUnique(args: Record<string, unknown>): Promise<unknown>;
  findMany(args?: Record<string, unknown>): Promise<unknown>;
  update(args: Record<string, unknown>): Promise<unknown>;
  updateMany?(args: Record<string, unknown>): Promise<unknown>;
  count?(args?: Record<string, unknown>): Promise<number>;
}

export interface ReviewerPrismaLikeClient {
  reviewRequest?: PrismaDelegate;
  notification?: PrismaDelegate;
  user?: PrismaDelegate;
  project?: PrismaDelegate;
}

const REQUEST_INCLUDE = {
  project: { select: { name: true } },
  requester: { select: { id: true, email: true, username: true, name: true } },
  // Phase P4: `role` lets the UI say "developer reviewer accepted".
  reviewer: { select: { id: true, email: true, username: true, name: true, role: true } },
} as const;

function toIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

function parseUserRow(row: unknown): ReviewerUserRef | null {
  if (!row || typeof row !== "object") return null;
  const data = row as {
    id?: unknown;
    email?: unknown;
    username?: unknown;
    name?: unknown;
    role?: unknown;
    availableAsReviewer?: unknown;
  };
  const role = normalizeRole(data.role);
  if (typeof data.id !== "string" || typeof data.email !== "string" || !role) return null;
  return {
    id: data.id,
    email: data.email,
    username: typeof data.username === "string" ? normalizeUsername(data.username) : null,
    ...(typeof data.name === "string" ? { name: data.name } : {}),
    role,
    // Phase P4 (absent on pre-P4 fake clients / rows: treated as "not opted in").
    availableAsReviewer: data.availableAsReviewer === true,
  };
}

function parseRequestRow(row: unknown): ReviewRequestRecord | null {
  if (!row || typeof row !== "object") return null;
  const data = row as Record<string, unknown>;
  if (typeof data.id !== "string" || typeof data.projectId !== "string" || typeof data.requesterId !== "string") return null;
  const project = (data.project ?? null) as { name?: unknown } | null;
  const requester = (data.requester ?? null) as { username?: unknown; email?: unknown } | null;
  const reviewer = (data.reviewer ?? null) as { email?: unknown; role?: unknown } | null;
  const status = isReviewRequestStatus(data.status) ? data.status : "PENDING";
  return {
    id: data.id,
    projectId: data.projectId,
    projectName: typeof project?.name === "string" ? project.name : null,
    requesterId: data.requesterId,
    requesterUsername: typeof requester?.username === "string" ? normalizeUsername(requester.username) : null,
    requesterEmail: typeof requester?.email === "string" ? requester.email : null,
    reviewerId: typeof data.reviewerId === "string" ? data.reviewerId : null,
    reviewerUsername: typeof data.reviewerUsername === "string" ? data.reviewerUsername : "",
    reviewerEmail: typeof reviewer?.email === "string" ? reviewer.email : null,
    reviewerRole: normalizeRole(reviewer?.role),
    message: typeof data.message === "string" ? data.message : null,
    status,
    createdAt: toIso(data.createdAt) ?? new Date(0).toISOString(),
    respondedAt: toIso(data.respondedAt),
  };
}

export function createPrismaReviewerRequestRepository(client: ReviewerPrismaLikeClient): ReviewerRequestRepository {
  function requestsDelegate(): PrismaDelegate {
    if (!client.reviewRequest) throw new Error("Prisma reviewRequest delegate is unavailable (client not generated).");
    return client.reviewRequest;
  }

  return {
    kind: "database",

    async findUserByUsername(username) {
      if (!client.user?.findUnique) return null;
      const row = await client.user.findUnique({ where: { username: normalizeUsername(username) } });
      return parseUserRow(row);
    },

    async findUserByEmail(email) {
      if (!client.user?.findUnique) return null;
      const row = await client.user.findUnique({ where: { email: email.trim().toLowerCase() } });
      return parseUserRow(row);
    },

    async findProject(projectId) {
      if (!client.project?.findUnique) return null;
      const row = (await client.project.findUnique({
        where: { id: projectId },
        include: { owner: { select: { id: true, email: true } } },
      })) as Record<string, unknown> | null;
      if (!row || typeof row.id !== "string" || typeof row.name !== "string") return null;
      const owner = (row.owner ?? null) as { id?: unknown; email?: unknown } | null;
      return {
        id: row.id,
        name: row.name,
        ownerId: typeof row.ownerId === "string" ? row.ownerId : typeof owner?.id === "string" ? owner.id : "",
        ...(typeof owner?.email === "string" ? { ownerEmail: owner.email } : {}),
      };
    },

    async createRequest(data) {
      const row = await requestsDelegate().create({
        data: {
          projectId: data.projectId,
          requesterId: data.requesterId,
          reviewerId: data.reviewerId ?? undefined,
          reviewerUsername: data.reviewerUsername,
          message: data.message ?? undefined,
          ...(data.status ? { status: data.status } : {}),
          ...(data.respondedAt ? { respondedAt: new Date(data.respondedAt) } : {}),
        },
        include: REQUEST_INCLUDE,
      });
      const parsed = parseRequestRow(row);
      if (!parsed) throw new Error("Prisma returned an unreadable ReviewRequest row.");
      return {
        ...parsed,
        requesterUsername: parsed.requesterUsername ?? data.requesterUsername ?? null,
        requesterEmail: parsed.requesterEmail ?? data.requesterEmail ?? null,
        // The relation is empty until someone responds; the caller already
        // resolved the addressed user's role, so keep it for the UI note.
        reviewerRole: parsed.reviewerRole ?? data.reviewerRole ?? null,
      };
    },

    async findRequestById(id) {
      const row = await requestsDelegate().findUnique({ where: { id }, include: REQUEST_INCLUDE });
      return parseRequestRow(row);
    },

    async listRequests(filter) {
      const where: Record<string, unknown> = {};
      if (filter.projectId) where.projectId = filter.projectId;
      if (filter.requesterId) where.requesterId = filter.requesterId;
      if (filter.reviewerUsername) where.reviewerUsername = normalizeUsername(filter.reviewerUsername);
      if (filter.reviewerId) where.reviewerId = filter.reviewerId;
      if (filter.status) where.status = filter.status;
      else if (filter.statuses?.length) where.status = { in: [...filter.statuses] };
      const rows = (await requestsDelegate().findMany({ where, include: REQUEST_INCLUDE, orderBy: { createdAt: "desc" } })) as unknown[];
      return rows.map(parseRequestRow).filter((r): r is ReviewRequestRecord => r !== null);
    },

    async updateRequest(id, patch) {
      const row = await requestsDelegate().update({
        where: { id },
        data: {
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.reviewerId !== undefined ? { reviewerId: patch.reviewerId } : {}),
          ...(patch.respondedAt !== undefined ? { respondedAt: patch.respondedAt ? new Date(patch.respondedAt) : null } : {}),
        },
        include: REQUEST_INCLUDE,
      });
      return parseRequestRow(row);
    },

    async createNotification(data) {
      if (!client.notification?.create) return null;
      const row = (await client.notification.create({
        data: {
          userId: data.userId,
          kind: data.kind,
          reviewRequestId: data.reviewRequestId ?? undefined,
          title: data.title,
          body: data.body ?? undefined,
        },
      })) as Record<string, unknown>;
      return {
        id: String(row.id ?? ""),
        userId: data.userId,
        kind: data.kind,
        reviewRequestId: data.reviewRequestId ?? null,
        title: data.title,
        body: data.body ?? null,
        readAt: toIso(row.readAt),
        createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
      };
    },

    async countUnreadNotifications(userId, kinds) {
      if (!client.notification?.count) return 0;
      const where: Record<string, unknown> = { userId, readAt: null };
      if (kinds?.length) where.kind = { in: [...kinds] };
      return client.notification.count({ where });
    },

    async markNotificationsRead(userId) {
      if (!client.notification?.updateMany) return 0;
      const result = (await client.notification.updateMany({
        where: { userId, readAt: null },
        data: { readAt: new Date() },
      })) as { count?: number };
      return typeof result.count === "number" ? result.count : 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Local (no-DB) repository: globalThis-backed store + seeded demo directory.
// The directory only exists so the demo flow can address the seeded
// `reviewer`/`admin` accounts (their real counterparts live in the DB in
// production, where the Prisma repository above is used instead).
// ---------------------------------------------------------------------------

interface LocalStore {
  requests: Map<string, ReviewRequestRecord>;
  notifications: Map<string, NotificationRecord>;
  users: Map<string, ReviewerUserRef>;
  sequence: number;
}

const LOCAL_KEY = "__raad_reviewer_requests_local__";

type LocalGlobals = typeof globalThis & { [LOCAL_KEY]?: LocalStore };

function localStore(): LocalStore {
  const globals = globalThis as LocalGlobals;
  if (!globals[LOCAL_KEY]) {
    const users = new Map<string, ReviewerUserRef>();
    for (const user of [
      { id: "user_admin", email: "admin@example.com", username: "admin", name: "Admin User", role: "admin" as Role },
      {
        id: "user_security_reviewer",
        email: "reviewer@example.com",
        username: "reviewer",
        name: "Security Reviewer",
        role: "security_reviewer" as Role,
      },
    ]) {
      users.set(user.username, user);
    }
    globals[LOCAL_KEY] = { requests: new Map(), notifications: new Map(), users, sequence: 0 };
  }
  return globals[LOCAL_KEY];
}

export interface LocalReviewerRequestRepositoryOptions {
  findProject?: (projectId: string) => Promise<ReviewProjectRef | null>;
  /** Extra directory lookup (e.g. the account repository) consulted after the seeded map. */
  findUser?: (username: string) => Promise<ReviewerUserRef | null>;
}

export function createLocalReviewerRequestRepository(
  options: LocalReviewerRequestRepositoryOptions = {},
): ReviewerRequestRepository {
  const store = localStore();

  async function userByUsername(username: string): Promise<ReviewerUserRef | null> {
    const normalized = normalizeUsername(username);
    const local = [...store.users.values()].find((u) => u.username === normalized) ?? null;
    if (local) return local;
    if (options.findUser) {
      const found = await options.findUser(normalized).catch(() => null);
      if (found) return found;
    }
    return null;
  }

  return {
    kind: "local",

    async findUserByUsername(username) {
      return userByUsername(username);
    },

    async findUserByEmail(email) {
      const local =
        [...store.users.values()].find((u) => u.email.trim().toLowerCase() === email.trim().toLowerCase()) ?? null;
      if (local) return local;
      if (options.findUser) {
        // The directory hook is keyed by username; an email lookup there is
        // best-effort via the seeded entries only.
        return null;
      }
      return null;
    },

    async findProject(projectId) {
      if (!options.findProject) return null;
      return options.findProject(projectId).catch(() => null);
    },

    async createRequest(data) {
      store.sequence += 1;
      const id = `rr_local_${store.sequence.toString(36)}_${randomHex(4)}`;
      const record: ReviewRequestRecord = {
        id,
        projectId: data.projectId,
        projectName: null,
        requesterId: data.requesterId,
        requesterUsername: data.requesterUsername ?? null,
        requesterEmail: data.requesterEmail ?? null,
        reviewerId: data.reviewerId ?? null,
        reviewerUsername: data.reviewerUsername,
        reviewerEmail: null,
        reviewerRole: data.reviewerRole ?? null,
        message: data.message ?? null,
        status: data.status ?? "PENDING",
        createdAt: new Date().toISOString(),
        respondedAt: data.respondedAt ?? null,
      };
      const project = options.findProject ? await options.findProject(data.projectId).catch(() => null) : null;
      if (project) record.projectName = project.name;
      store.requests.set(id, record);
      return { ...record };
    },

    async findRequestById(id) {
      const found = store.requests.get(id);
      return found ? { ...found } : null;
    },

    async listRequests(filter) {
      let rows = [...store.requests.values()];
      if (filter.projectId) rows = rows.filter((r) => r.projectId === filter.projectId);
      if (filter.requesterId) rows = rows.filter((r) => r.requesterId === filter.requesterId);
      if (filter.reviewerUsername)
        rows = rows.filter((r) => r.reviewerUsername === normalizeUsername(filter.reviewerUsername!));
      if (filter.reviewerId) rows = rows.filter((r) => r.reviewerId === filter.reviewerId);
      if (filter.status) rows = rows.filter((r) => r.status === filter.status);
      else if (filter.statuses?.length) rows = rows.filter((r) => filter.statuses!.includes(r.status));
      return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((r) => ({ ...r }));
    },

    async updateRequest(id, patch) {
      const existing = store.requests.get(id);
      if (!existing) return null;
      const updated: ReviewRequestRecord = {
        ...existing,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.reviewerId !== undefined ? { reviewerId: patch.reviewerId } : {}),
        ...(patch.respondedAt !== undefined ? { respondedAt: patch.respondedAt } : {}),
      };
      store.requests.set(id, updated);
      return { ...updated };
    },

    async createNotification(data) {
      store.sequence += 1;
      const record: NotificationRecord = {
        id: `ntf_local_${store.sequence.toString(36)}_${randomHex(4)}`,
        userId: data.userId,
        kind: data.kind,
        reviewRequestId: data.reviewRequestId ?? null,
        title: data.title,
        body: data.body ?? null,
        readAt: null,
        createdAt: new Date().toISOString(),
      };
      store.notifications.set(record.id, record);
      return { ...record };
    },

    async countUnreadNotifications(userId, kinds) {
      return [...store.notifications.values()].filter(
        (n) => n.userId === userId && !n.readAt && (!kinds?.length || kinds.includes(n.kind)),
      ).length;
    },

    async markNotificationsRead(userId) {
      let updated = 0;
      for (const [id, notification] of store.notifications) {
        if (notification.userId === userId && !notification.readAt) {
          store.notifications.set(id, { ...notification, readAt: new Date().toISOString() });
          updated += 1;
        }
      }
      return updated;
    },
  };
}

let localSingleton: ReviewerRequestRepository | null = null;

/** Shared local repository (one per process) so routes/pages see the same store. */
export function getLocalReviewerRequestRepository(
  options: LocalReviewerRequestRepositoryOptions = {},
): ReviewerRequestRepository {
  localSingleton ??= createLocalReviewerRequestRepository(options);
  return localSingleton;
}

/** Test seam: register a user in the local directory (no-DB mode). */
export function registerLocalReviewerUser(user: ReviewerUserRef): void {
  const store = localStore();
  if (user.username) store.users.set(normalizeUsername(user.username), user);
}

/** Test seam: clears the local store (requests, notifications, seeded users reset). */
export function resetLocalReviewerRequestStoreForTests(): void {
  const globals = globalThis as LocalGlobals;
  delete globals[LOCAL_KEY];
  localSingleton = null;
}
