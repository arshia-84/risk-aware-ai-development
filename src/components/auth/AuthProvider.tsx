"use client";

// Client-side Auth.js session context (Phase 6). Mounted once in the root layout.
import React from "react";
import type { ReactNode } from "react";
import { SessionProvider } from "next-auth/react";

export function AuthProvider({ children }: { children: ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>;
}
