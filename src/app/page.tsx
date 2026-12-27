// Root route (Phase P3): there is no separate workspace/demo UI any more —
// signed-in users land on their dashboard, anonymous visitors on sign-in.
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.

export default async function HomePage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard");
  redirect("/dashboard");
}
