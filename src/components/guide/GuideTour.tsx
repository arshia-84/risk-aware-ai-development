"use client";

// GuideTour (interactive onboarding/help): a floating Help button plus a
// step-by-step modal walkthrough of the Risk-Aware AI Development workflow.
//
// Design notes:
// - Self-contained: mounted once in the root layout. Any component can open it
//   via `openGuide()` (src/components/guide/guideEvents.ts) — e.g. the header
//   Help button — without sharing React state.
// - Auto-opens once on the user's first dashboard visit (localStorage gate),
//   then never again unless they press Help / "Restart guide".
// - Robust by construction: it does not depend on live page elements, so it
//   works on every route. Step content is static and accurate to the app.
// - Accessibility: role="dialog"/aria-modal, Esc to close, body scroll lock,
//   focus moved into the dialog on open, a progressbar for step progress, and
//   reduced-motion support (matches NewAnalysisForm's animation stance: no
//   AnimatePresence/exit — entering panel animates only).

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileSearch,
  HelpCircle,
  Link2,
  Lock,
  Rocket,
  Settings as SettingsIcon,
  ShieldAlert,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { GUIDE_OPEN_EVENT } from "./guideEvents";

const STORAGE_KEY = "raaid.guide.seen";

type GuideStep = {
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  bullets?: string[];
  cta?: { href: string; label: string };
};

const STEPS: GuideStep[] = [
  {
    id: "welcome",
    icon: Sparkles,
    title: "Let AI Build. Let Risk Decide.",
    description:
      "Risk-Aware AI Development turns a project description into a scored, task-by-task risk assessment — then gates anything high-risk behind a human decision before it reaches your AI builder.",
    bullets: [
      "Every analysis is saved as a project and survives restarts.",
      "Nothing runs until you press Analyze — refreshes only re-read the database.",
    ],
  },
  {
    id: "analyze",
    icon: FileSearch,
    title: "Start a new analysis",
    description:
      "Describe what you want to build. The risk engine decomposes it into tasks and scores each one from 0–100 across five risk dimensions, then saves the result as your project.",
    bullets: [
      "Step 1 — give the project a name and a requirement prompt.",
      "Step 2 — choose who handles approvals (yourself or a reviewer).",
      "Step 3 — review the summary and press Analyze & save project.",
    ],
    cta: { href: "/dashboard/new", label: "Open new analysis" },
  },
  {
    id: "tiers",
    icon: ShieldAlert,
    title: "Read the risk tiers",
    description:
      "Each task lands in a tier — LOW, MEDIUM, or HIGH. Open a project to see the risk-distribution chart, per-dimension bars, why it is risky, what could go wrong, and the required controls.",
    bullets: [
      "LOW (0–39) · MEDIUM (40–69) · HIGH (70–100).",
      "Tasks are sorted highest-risk first on the project page.",
    ],
    cta: { href: "/dashboard", label: "Go to dashboard" },
  },
  {
    id: "gate",
    icon: Lock,
    title: "The approval gate",
    description:
      "HIGH-risk tasks are blocked until a human approves or rejects them. MEDIUM tasks can be approved too. Each decision is governance-signed and appended to the audit ledger — approving is a real, recorded action, not a click-through.",
    bullets: [
      "A designated reviewer (or admin) decides HIGH-risk tasks.",
      "Rejecting is just as valid as approving — both are logged.",
    ],
  },
  {
    id: "handoff",
    icon: FileDown,
    title: "Hand off to your AI builder",
    description:
      "Every task carries a governance-signed Handoff Prompt. Copy it or download it as a .md file to brief your AI agent with the task context, risk tier, and required controls baked in.",
    bullets: [
      "LOW / MEDIUM prompts are ready immediately.",
      "HIGH prompts unlock only after the task is approved.",
    ],
  },
  {
    id: "reviewer",
    icon: UserCheck,
    title: "Bring in a security reviewer",
    description:
      "Request a reviewer by @username, or handle approvals yourself. Reviewers see your requests in their Inbox and accept or decline — once accepted, only that reviewer (or an admin) can decide the project's HIGH-risk tasks.",
    bullets: [
      "Requests can be sent during analysis or later from the project page.",
      "The Inbox badge in the top nav counts pending requests addressed to you.",
    ],
    cta: { href: "/dashboard/inbox", label: "Open inbox" },
  },
  {
    id: "audit",
    icon: Link2,
    title: "Trust the audit chain",
    description:
      "Every approval decision is hash-linked into a tamper-evident ledger. Each entry chains to the previous one's hash, so any tampering breaks the chain visibly. Export the full chain as CSV or JSON for compliance.",
    bullets: [
      "The project page shows a Chain verified / BROKEN indicator.",
      "Project owners and approvers can export the audit report.",
    ],
  },
  {
    id: "profile",
    icon: SettingsIcon,
    title: "Set up your profile",
    description:
      "Add a @username so teammates can request you as a reviewer, and toggle your reviewer availability on or off. Your role (developer, security reviewer, or admin) controls which gates you can decide.",
    cta: { href: "/dashboard/settings", label: "Open settings" },
  },
];

function isSeen(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function GuideTour() {
  const pathname = usePathname();
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [seen, setSeen] = useState(false);
  const seenRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);

  const hiddenOnRoute = pathname === "/login" || pathname === "/signup";

  // Read the "seen" flag once on mount (client-only, SSR-safe).
  useEffect(() => {
    const s = isSeen();
    seenRef.current = s;
    setSeen(s);
  }, []);

  // Auto-open on the first dashboard visit, once.
  useEffect(() => {
    if (open || seenRef.current || hiddenOnRoute) return;
    if (!pathname || !pathname.startsWith("/dashboard")) return;
    const timer = window.setTimeout(() => setOpen(true), 600);
    return () => window.clearTimeout(timer);
  }, [pathname, open, hiddenOnRoute]);

  // Any component can request the guide via openGuide().
  useEffect(() => {
    const handler = () => setOpen(true);
    window.addEventListener(GUIDE_OPEN_EVENT, handler);
    return () => window.removeEventListener(GUIDE_OPEN_EVENT, handler);
  }, []);

  const markSeen = useCallback(() => {
    seenRef.current = true;
    setSeen(true);
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* localStorage may be unavailable (private mode) — non-fatal. */
    }
  }, []);

  // Esc to close + body scroll lock while the dialog is open.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Return focus to the trigger when the dialog closes.
  useEffect(() => {
    if (!open) fabRef.current?.focus();
  }, [open]);

  const close = useCallback(() => setOpen(false), []);
  const skip = useCallback(() => {
    markSeen();
    setOpen(false);
  }, [markSeen]);

  const total = STEPS.length;
  const current = STEPS[step];
  const isLast = step === total - 1;
  const Icon = current.icon;

  function goNext() {
    if (isLast) {
      markSeen();
      setOpen(false);
      return;
    }
    setStep((s) => Math.min(s + 1, total - 1));
  }
  function goBack() {
    setStep((s) => Math.max(s - 1, 0));
  }
  function restart() {
    setStep(0);
    setOpen(true);
  }

  const enter = reduceMotion
    ? {}
    : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.2 } };

  return (
    <>
      <button
        ref={fabRef}
        type="button"
        onClick={() => {
          setStep(0);
          setOpen(true);
        }}
        aria-label="Help & guide"
        aria-expanded={open}
        data-testid="guide-help-button"
        className={`fixed bottom-5 right-5 z-50 inline-flex items-center gap-1.5 rounded-full border border-sky-400/40 bg-[#0b1220]/90 px-3.5 py-2.5 text-xs font-semibold text-sky-200 shadow-[0_12px_30px_rgba(0,0,0,0.45)] backdrop-blur-md transition hover:border-sky-400/70 hover:text-white ${
          seen ? "" : "ring-2 ring-sky-400/40 animate-pulse"
        } ${hiddenOnRoute ? "hidden" : ""}`}
      >
        <HelpCircle className="h-4 w-4" aria-hidden />
        <span className="hidden sm:inline">Help</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" aria-hidden />
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="guide-title"
            aria-describedby="guide-description"
            data-testid="guide-dialog"
            {...enter}
            className="relative flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-sky-300/20 bg-[#0b1220]/97 shadow-[0_24px_60px_rgba(0,0,0,0.6)] backdrop-blur-md focus:outline-none"
          >
            <header className="flex items-center justify-between gap-3 border-b border-white/5 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/10 text-sky-300">
                  <Icon className="h-4 w-4" aria-hidden />
                </span>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                    Guide · Step {step + 1} of {total}
                  </p>
                  <h2 id="guide-title" className="text-sm font-semibold text-white">
                    {current.title}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={close}
                aria-label="Close guide"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </header>

            <div className="flex items-center gap-1.5 px-5 pt-3" aria-hidden>
              {STEPS.map((s, index) => (
                <span
                  key={s.id}
                  className={`h-1 flex-1 rounded-full transition-colors ${
                    index <= step ? "bg-sky-400" : "bg-white/10"
                  }`}
                />
              ))}
            </div>
            <div className="sr-only" role="progressbar" aria-label="Guide progress" aria-valuenow={step + 1} aria-valuemin={1} aria-valuemax={total} />

            <div className="overflow-y-auto px-5 py-4">
              <motion.div key={current.id} {...enter} className="space-y-3">
                <p id="guide-description" className="text-sm leading-relaxed text-slate-300">
                  {current.description}
                </p>
                {current.bullets && current.bullets.length > 0 && (
                  <ul className="space-y-1.5">
                    {current.bullets.map((bullet) => (
                      <li key={bullet} className="flex gap-2 text-xs leading-relaxed text-slate-400">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {current.cta && (
                  <Link
                    href={current.cta.href}
                    onClick={() => {
                      markSeen();
                      setOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20"
                  >
                    {current.cta.label}
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                )}
              </motion.div>
            </div>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 px-5 py-3.5">
              <button
                type="button"
                onClick={skip}
                className="text-xs font-medium text-slate-400 transition hover:text-slate-200"
              >
                Skip guide
              </button>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={goBack}
                  disabled={step === 0}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-400/40 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                  Back
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 shadow-glow transition hover:bg-sky-400"
                >
                  {isLast ? (
                    <>
                      <Rocket className="h-3.5 w-3.5" aria-hidden />
                      Get started
                    </>
                  ) : (
                    <>
                      Next
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                    </>
                  )}
                </button>
              </span>
            </footer>
          </motion.div>
        </div>
      )}

      {/* Discreet "restart the guide" affordance, shown only after completion. */}
      {seen && !open && !hiddenOnRoute && (
        <button
          type="button"
          onClick={restart}
          data-testid="guide-restart"
          className="fixed bottom-5 right-20 z-40 hidden rounded-full border border-slate-700 bg-[#0b1220]/80 px-3 py-2.5 text-[11px] font-medium text-slate-400 backdrop-blur-md transition hover:border-sky-400/40 hover:text-sky-200 sm:inline-flex"
          aria-label="Restart the guide"
        >
          Restart guide
        </button>
      )}
    </>
  );
}

export default GuideTour;
