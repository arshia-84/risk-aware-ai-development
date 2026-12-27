// /demo (legacy): the demo workspace was removed in Phase P3. Old links and
// bookmarks redirect to the real new-analysis page instead of starting a
// second, unpersisted flow.
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.

export default async function DemoPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdashboard%2Fnew");
  redirect("/dashboard/new");
}
