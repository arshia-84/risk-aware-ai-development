"use client";

// Account bar (Phase 6): signed-in email + role + Log out, or Sign in / Create account.
// Hidden on the sign-in and sign-up pages themselves.
import React, { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SignOutButton } from "./SignOutButton";

const ROLE_LABEL: Record<string, string> = {
  developer: "Developer",
  security_reviewer: "Security reviewer",
  admin: "Admin",
};

export function AccountHeader() {
  const { data: session, status } = useSession();
  const pathname = usePathname();
  // Phase P2: inbox badge = pending asks addressed to me + unread
  // accept/reject responses to my asks. Refetched on navigation so acting on
  // a request (or opening the inbox, which marks notifications read) clears it.
  const [badgeCount, setBadgeCount] = useState(0);
  const signedIn = Boolean(session?.user);
  useEffect(() => {
    if (!signedIn) {
      setBadgeCount(0);
      return;
    }
    let cancelled = false;
    fetch("/api/reviewer-requests?status=pending", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { badgeCount?: number; pendingCount?: number };
      })
      .then((payload) => {
        if (!cancelled && payload) setBadgeCount(payload.badgeCount ?? payload.pendingCount ?? 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [signedIn, pathname]);

  if (pathname === "/login" || pathname === "/signup") return null;
  if (status === "loading") return null;

  const user = session?.user;
  if (!user) {
    return (
      <nav aria-label="Account" className="flex items-center justify-end gap-2 border-b border-slate-800/90 bg-[#070b12] px-4 py-2 sm:px-6">
        <Link href="/login" className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:text-white">
          Sign in
        </Link>
        <Link
          href="/signup"
          className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20"
        >
          Create account
        </Link>
      </nav>
    );
  }

  return (
    <nav aria-label="Account" className="flex flex-wrap items-center justify-end gap-3 border-b border-slate-800/90 bg-[#070b12] px-4 py-2 sm:px-6">
      <Link href="/dashboard" className="text-xs font-medium text-slate-300 transition hover:text-white">
        Dashboard
      </Link>
      <Link href="/dashboard/new" className="text-xs font-medium text-slate-300 transition hover:text-white">
        New analysis
      </Link>
      <Link
        href="/dashboard/inbox"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 transition hover:text-white"
        aria-label={badgeCount > 0 ? `Inbox, ${badgeCount} unread` : "Inbox"}
      >
        Inbox
        {badgeCount > 0 && (
          <span
            data-testid="inbox-badge"
            className="inline-flex min-w-5 items-center justify-center rounded-full bg-cyan-500 px-1 py-0.5 text-[10px] font-bold text-slate-950"
          >
            {badgeCount}
          </span>
        )}
      </Link>
      <Link href="/" className="text-xs font-medium text-slate-300 transition hover:text-white">
        Workspace
      </Link>
      <div className="flex items-center gap-2" data-testid="account-identity">
        <span className="font-mono text-xs text-slate-200">{user.email}</span>
        <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-200">
          {ROLE_LABEL[user.role] ?? user.role}
        </span>
      </div>
      <SignOutButton />
    </nav>
  );
}
