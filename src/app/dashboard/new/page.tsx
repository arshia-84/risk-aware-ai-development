// /dashboard/new (Phase 7): start a tracked analysis. The form reuses the
// existing analyze endpoint (SSE + JSON fallback); the server persists the
// result as a Project owned by the signed-in user and the form redirects to
// /dashboard/projects/[id].
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const metadata = { title: "New analysis · Risk-Aware AI Development" };

export default async function NewAnalysisPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard%2Fnew");

  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-white">New analysis</h1>
        <p className="mt-1 text-sm text-slate-400">
          Describe what you want to build. The risk engine decomposes it into tasks, scores every task, and saves
          the result as a project owned by {session.user.email}.
        </p>
      </header>
      <section className="rounded-xl border border-slate-800 bg-[#0b111c] p-5">
        <NewAnalysisForm />
      </section>
    </main>
  );
}
