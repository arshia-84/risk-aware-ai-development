// Type augmentation for Auth.js (Phase 6): the session/JWT carry the app user id
// and RBAC role. Keep in sync with `lib/auth/config.ts`.
import type { DefaultSession } from "next-auth";
import type { Role } from "@lib/auth/rbac";

declare module "next-auth" {
  interface User {
    role?: Role;
    /** Phase P2: unique `User.username`, carried into the JWT/session. */
    username?: string | null;
  }
  interface Session {
    user: {
      id: string;
      role: Role;
      username: string | null;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    uid?: string;
    role?: Role;
    username?: string | null;
  }
}
