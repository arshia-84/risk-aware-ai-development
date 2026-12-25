// /dashboard/new (Phase 7): start a tracked analysis. The form reuses the
// existing analyze endpoint (SSE + JSON fallback); the server persists the
// result as a Project owned by the signed-in user and the form redirects to
// /dashboard/projects/[id].
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";
import { NewAnalysisForm } from "@/components/dashboard/NewAnalysisForm";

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
