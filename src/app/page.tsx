// Root route (Phase 6): the risk workspace. Requires a session; middleware and this
// server-side check both redirect anonymous visitors to /login.
import { redirect } from "next/navigation";
import RiskAwareDemo from "@/components/RiskAwareDemo";
import { auth } from "@lib/auth/nextauth";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export default async function HomePage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2F");
  return <RiskAwareDemo />;
}
