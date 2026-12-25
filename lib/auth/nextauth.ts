// Node-runtime Auth.js instance (Phase 6): Credentials provider + JWT sessions.
// Imported by the `[...nextauth]` route and by server code that reads the session.
// Middleware uses `lib/auth/config.ts` instead (edge-safe).

import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { authConfig } from "./config";
import { authorizeCredentials } from "./credentials";
import { getAccountRepository } from "./userStore";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      id: "credentials",
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      authorize: async (credentials) => {
        const repository = await getAccountRepository();
        return authorizeCredentials(credentials, repository);
      },
    }),
  ],
});
