import type { Actor } from "@lib/auth/actor";
import type { Role } from "@lib/auth/rbac";

export const DEFAULT_ACTOR_EMAILS: Record<Role, string> = {
  developer: "developer@example.com",
  security_reviewer: "reviewer@example.com",
  admin: "admin@example.com",
};

export function makeActor(role: Role, email?: string): Actor {
  const resolvedEmail = email ?? DEFAULT_ACTOR_EMAILS[role];
  return {
    id: `actor_${role}`,
    email: resolvedEmail,
    role,
    source: "actor-headers",
  };
}
