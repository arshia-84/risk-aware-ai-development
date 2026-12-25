// Reads the signed-in user from the Auth.js session (Phase 6). Node runtime only.

import { normalizeRole, type Role } from "./rbac";
import { auth } from "./nextauth";

export interface SessionActor {
  id: string;
  email: string;
  name?: string;
  role: Role;
}

/** Returns `null` when there is no session, or the session is malformed. */
export async function readSessionActor(): Promise<SessionActor | null> {
  const session = await auth();
  const user = session?.user;
  if (!user?.id || !user.email) return null;
  const role = normalizeRole(user.role);
  if (!role) return null;
  return {
    id: user.id,
    email: user.email.trim().toLowerCase(),
    ...(user.name ? { name: user.name } : {}),
    role,
  };
}
