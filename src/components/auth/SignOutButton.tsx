"use client";

import React from "react";
import { signOut } from "next-auth/react";
import { LogOut } from "lucide-react";
import { useState } from "react";

export function SignOutButton({ className }: { className?: string }) {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        setPending(true);
        // Clears the session cookie server-side, then returns to the sign-in page.
        void signOut({ callbackUrl: "/login" });
      }}
      className={
        className ??
        "inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-rose-500/50 hover:text-white disabled:opacity-60"
      }
    >
      <LogOut className="h-3.5 w-3.5" />
      {pending ? "Signing out…" : "Log out"}
    </button>
  );
}
