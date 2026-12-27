// /dashboard/settings (Phase P3, extended in P4): account summary, editable
// username, security-reviewer availability, and AI provider (BYOK) status.
// API keys are never entered in the browser or stored in the database — they
// are server environment variables managed by whoever deployed the app. This
// page only reports (secret-free) which provider/model is active and whether
// a key for it is configured, via getAiStatus() (the same snapshot /api/health
// uses), plus the env-var names an operator needs to bring their own key.
import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { KeyRound, ShieldCheck, UserRound } from "lucide-react";
import { getAiStatus } from "@lib/ai/provider";
import { auth } from "@lib/auth/nextauth";
import { getUserProfileStore } from "@lib/auth/userProfile";
import { ReviewerAvailabilityToggle } from "@/components/dashboard/ReviewerAvailabilityToggle";
import { UsernameForm } from "@/components/dashboard/UsernameForm";

export const metadata = { title: "Settings · Risk-Aware AI Development" };

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<string, string> = {
  developer: "Developer",
  security_reviewer: "Security reviewer",
  admin: "Admin",
};

const ENV_BY_PROVIDER: Record<string, string[]> = {
  kaya: ["AI_PROVIDER=kaya", "OPENAI_API_KEY=…", "OPENAI_BASE_URL (optional)", "OPENAI_MODEL (optional)"],
  openai: ["AI_PROVIDER=openai", "OPENAI_API_KEY=…", "OPENAI_BASE_URL (optional)", "OPENAI_MODEL (optional)"],
  gemini: ["AI_PROVIDER=gemini", "GEMINI_API_KEY=…", "GEMINI_MODEL (optional)"],
  anthropic: ["AI_PROVIDER=anthropic", "ANTHROPIC_API_KEY=…", "ANTHROPIC_MODEL (optional)"],
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/5 py-2.5 last:border-0">
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="text-sm text-slate-100">{children}</dd>
    </div>
  );
}

export default async function SettingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard%2Fsettings");
  const user = session.user;

  const ai = getAiStatus();
  const providerEnv = ENV_BY_PROVIDER[ai.provider] ?? ENV_BY_PROVIDER.kaya;

  // Phase P4: `User.availableAsReviewer` (false when there is no database —
  // nobody can sign in without one, so this is never a wrong answer).
  const profileStore = await getUserProfileStore().catch(() => null);
  const profile = profileStore && user.id ? await profileStore.findById(user.id).catch(() => null) : null;
  const username = profile?.username ?? user.username ?? null;

  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Settings</h1>
        <p className="mt-1 text-sm text-slate-400">
          Your account and the AI provider powering analysis. Keys are configured by the deployment operator — they
          are never shown or stored here.
        </p>
      </header>

      <section aria-label="Account" className="glass-card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <UserRound className="h-4 w-4 text-sky-300" aria-hidden />
          Account
        </h2>
        <dl className="mt-3">
          <Row label="Email">
            <span className="font-mono">{user.email}</span>
          </Row>
          <Row label="Username">{username ? <span className="font-mono">@{username}</span> : "—"}</Row>
          <Row label="Role">{ROLE_LABEL[user.role] ?? user.role}</Row>
        </dl>
      </section>

      <UsernameForm currentUsername={username} />

      <ReviewerAvailabilityToggle
        initialAvailable={profile?.availableAsReviewer ?? false}
        role={user.role}
      />

      <section aria-label="AI provider" className="glass-card p-5" data-testid="ai-provider-settings">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4 text-sky-300" aria-hidden />
          AI provider (bring your own key)
        </h2>
        <dl className="mt-3">
          <Row label="Provider">
            <span className="font-mono capitalize">{ai.provider}</span>
          </Row>
          <Row label="Model">
            <span className="font-mono">{ai.model}</span>
          </Row>
          <Row label="API key">
            {ai.configured ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-300">
                <ShieldCheck className="h-4 w-4" aria-hidden /> Configured on the server
              </span>
            ) : (
              <span className="text-amber-300">Not configured — analysis will fail until a key is set</span>
            )}
          </Row>
        </dl>

        <p className="mt-4 text-sm leading-relaxed text-slate-400">
          To use your own key, the operator sets these variables in the deployment environment and restarts the
          server (see <span className="font-mono text-slate-300">.env.example</span>):
        </p>
        <ul className="mt-2 space-y-1">
          {providerEnv.map((entry) => (
            <li key={entry} className="font-mono text-xs text-sky-200">
              {entry}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-500">
          With no explicit <span className="font-mono">AI_PROVIDER</span>, the active provider is auto-selected from
          whichever key is present. Keys stay server-side only — the browser never sends or stores them.
        </p>
      </section>

      <p className="text-xs text-slate-500">
        <Link href="/dashboard" className="text-sky-300 underline-offset-2 hover:underline">
          Back to your projects
        </Link>
      </p>
    </main>
  );
}
