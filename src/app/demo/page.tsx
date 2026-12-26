// /demo (Phase 6): REQUIRES a session. Middleware redirects anonymous requests to
// /login?callbackUrl=/demo; this server-side check is defence in depth.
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

export default async function DemoPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdemo");
  return <RiskAwareDemo />;
}
