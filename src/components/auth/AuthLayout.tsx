import React from "react";
// Shared layout for the account pages (/login, /signup) — Phase 6.
// Phase P3: shared deep-navy glass theme (blue primary; red only for errors/HIGH).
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
    <div className="relative min-h-screen text-slate-100">
      <div className="relative mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
        <Link href="/" className="mb-6 flex items-center justify-center gap-3" aria-label="Risk-Aware AI Development home">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/10 text-sky-300 shadow-glow">
            <ShieldAlert className="h-5 w-5" />
          </span>
          <span className="text-base font-semibold tracking-tight text-white">Risk-Aware AI Development</span>
        </Link>

        <section className="glass-card relative overflow-hidden p-6 sm:p-7">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-sky-400 via-blue-500 to-sky-300" />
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
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/20 aria-[invalid=true]:border-rose-500/70";

export const authPrimaryButtonClass =
  "inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60";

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
      : "border-sky-500/30 bg-sky-500/10 text-cyan-100";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-sm ${className}`}>
      {children}
    </div>
  );
}
