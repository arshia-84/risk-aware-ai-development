"use client";

// Top navigation (Phase 6 + P3): brand, primary links (Dashboard, New
// Analysis, Inbox with badge, Settings), and a user menu (identity + role,
// Settings, Sign out). Hidden on the sign-in and sign-up pages themselves.

import React, { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, HelpCircle, Inbox, LayoutDashboard, PlusCircle, Settings, ShieldAlert } from "lucide-react";
import { SignOutButton } from "./SignOutButton";
import { openGuide } from "@/components/guide/guideEvents";

const ROLE_LABEL: Record<string, string> = {
  developer: "Developer",
  security_reviewer: "Security reviewer",
  admin: "Admin",
};

function navLinkClass(active: boolean): string {
  return `inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
    active ? "bg-sky-500/15 text-sky-200 ring-1 ring-sky-400/30" : "text-slate-300 hover:bg-white/5 hover:text-white"
  }`;
}

export function AccountHeader() {
  const { data: session, status } = useSession();
  const pathname = usePathname();
  // Phase P2/P3: inbox badge = pending asks addressed to me + unread
  // accept/reject responses to my asks. Refetched on navigation so acting on
  // a request (or opening the inbox, which marks notifications read) clears it.
  const [badgeCount, setBadgeCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const signedIn = Boolean(session?.user);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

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
  const brand = (
    <Link href={user ? "/dashboard" : "/login"} className="flex items-center gap-2" aria-label="Risk-Aware AI Development home">
      <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/10 text-sky-300">
        <ShieldAlert className="h-4 w-4" aria-hidden />
      </span>
      <span className="hidden text-sm font-semibold tracking-tight text-white sm:inline">Risk-Aware AI</span>
    </Link>
  );

  if (!user) {
    return (
      <nav
        aria-label="Account"
        className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-sky-300/10 bg-[#070b14]/85 px-4 py-2 backdrop-blur-md sm:px-6"
      >
        {brand}
        <span className="flex items-center gap-2">
          <Link href="/login" className={navLinkClass(false)}>
            Sign in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20"
          >
            Create account
          </Link>
        </span>
      </nav>
    );
  }

  const initials = (user.email ?? "?").slice(0, 2).toUpperCase();

  return (
    <nav
      aria-label="Account"
      className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-sky-300/10 bg-[#070b14]/85 px-4 py-2 backdrop-blur-md sm:px-6"
    >
      {brand}

      <span className="flex items-center gap-1 sm:gap-2">
        <Link href="/dashboard" className={navLinkClass(pathname === "/dashboard")} aria-current={pathname === "/dashboard" ? "page" : undefined}>
          <LayoutDashboard className="h-3.5 w-3.5" aria-hidden />
          Dashboard
        </Link>
        <Link href="/dashboard/new" className={navLinkClass(pathname?.startsWith("/dashboard/new") ?? false)}>
          <PlusCircle className="h-3.5 w-3.5" aria-hidden />
          New Analysis
        </Link>
        <Link
          href="/dashboard/inbox"
          className={navLinkClass(pathname?.startsWith("/dashboard/inbox") ?? false)}
          aria-label={badgeCount > 0 ? `Inbox, ${badgeCount} unread` : "Inbox"}
          aria-current={pathname?.startsWith("/dashboard/inbox") ? "page" : undefined}
        >
          <Inbox className="h-3.5 w-3.5" aria-hidden />
          Inbox
          {badgeCount > 0 && (
            <span
              data-testid="inbox-badge"
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-sky-500 px-1 py-0.5 text-[10px] font-bold text-slate-950"
            >
              {badgeCount}
            </span>
          )}
        </Link>
        <Link href="/dashboard/settings" className={navLinkClass(pathname?.startsWith("/dashboard/settings") ?? false)}>
          <Settings className="h-3.5 w-3.5" aria-hidden />
          Settings
        </Link>
        <button
          type="button"
          onClick={openGuide}
          aria-label="Help & guide"
          data-testid="header-help-button"
          className={navLinkClass(false)}
        >
          <HelpCircle className="h-3.5 w-3.5" aria-hidden />
          <span className="hidden sm:inline">Help</span>
        </button>

        <div className="relative ml-1">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-200 transition hover:bg-white/5"
            data-testid="account-identity"
          >
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-full border border-sky-400/40 bg-sky-500/15 text-[11px] font-bold text-sky-200"
            >
              {initials}
            </span>
            <span className="hidden max-w-40 truncate font-mono md:inline">{user.email}</span>
            <span className="hidden rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-200 lg:inline">
              {ROLE_LABEL[user.role] ?? user.role}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden />
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="User menu"
              className="absolute right-0 top-full z-50 mt-2 w-56 rounded-xl border border-sky-300/15 bg-[#0b1220]/97 p-2 shadow-[0_18px_40px_rgba(0,0,0,0.5)] backdrop-blur-md"
            >
              <div className="px-2 py-1.5">
                <p className="truncate font-mono text-xs text-slate-100">{user.email}</p>
                <p className="mt-0.5 text-[11px] uppercase tracking-wide text-sky-300">
                  {ROLE_LABEL[user.role] ?? user.role}
                  {user.username ? <span className="normal-case text-slate-400"> · @{user.username}</span> : null}
                </p>
              </div>
              <Link
                href="/dashboard/settings"
                role="menuitem"
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/5"
              >
                <Settings className="h-3.5 w-3.5" aria-hidden />
                Settings
              </Link>
              <div className="mt-1 border-t border-white/5 pt-1">
                <SignOutButton className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/5 hover:text-white disabled:opacity-60" />
              </div>
            </div>
          )}
        </div>
      </span>
    </nav>
  );
}
