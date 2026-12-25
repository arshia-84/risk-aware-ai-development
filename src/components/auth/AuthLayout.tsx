import React from "react";
// Shared layout for the account pages (/login, /signup) — Phase 6.
// Same dark slate base as the demo, cyan (blue) primary and rose (red) accents.
import type { ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import Link from "next/link";

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="relative min-h-screen bg-[#070b12] text-slate-100 selection:bg-cyan-500/30 selection:text-cyan-200">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.08),transparent_55%),radial-gradient(ellipse_at_bottom,rgba(244,63,94,0.06),transparent_55%)]" />
      <div className="relative mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
        <Link href="/" className="mb-6 flex items-center justify-center gap-3" aria-label="Risk-Aware AI Development home">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 shadow-[0_0_20px_rgba(34,211,238,0.15)]">
            <ShieldAlert className="h-5 w-5" />
          </span>
          <span className="text-base font-semibold tracking-tight text-white">Risk-Aware AI Development</span>
        </Link>

        <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-[#0b111c]/95 p-6 shadow-[0_20px_60px_rgba(0,0,0,0.45)] sm:p-7">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-cyan-400 via-sky-500 to-rose-500" />
          <h1 className="text-xl font-semibold tracking-tight text-white">{title}</h1>
          <p className="mt-1 text-sm text-slate-400">{subtitle}</p>
          <div className="mt-6">{children}</div>
        </section>

        {footer && <div className="mt-5 text-center text-sm text-slate-400">{footer}</div>}
      </div>
    </div>
  );
}

export const authInputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-cyan-500/70 focus:ring-2 focus:ring-cyan-500/20 aria-[invalid=true]:border-rose-500/70";

export const authPrimaryButtonClass =
  "inline-flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-60";

export function AuthField({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-slate-300">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-rose-300" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function AuthAlert({ tone, children }: { tone: "error" | "info"; children: ReactNode }) {
  const className =
    tone === "error"
      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
      : "border-cyan-500/30 bg-cyan-500/10 text-cyan-100";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-sm ${className}`}>
      {children}
    </div>
  );
}
