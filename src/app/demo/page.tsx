// /demo (Phase 6): REQUIRES a session. Middleware redirects anonymous requests to
// /login?callbackUrl=/demo; this server-side check is defence in depth.
import { redirect } from "next/navigation";
import RiskAwareDemo from "@/components/RiskAwareDemo";
import { auth } from "@lib/auth/nextauth";

// Cloudflare Pages/Workers: the @cloudflare/next-on-pages adapter refuses to
// build any non-static route that is not explicitly on the Edge runtime
// (`export const runtime = "edge"`). Every route/page below therefore opts
// into Edge; Node-only modules are either absent (bcryptjs, Web Crypto,
// Neon serverless driver) or reached only via `lib/nodeBuiltins.ts`
// (`process.getBuiltinModule` — never a static `node:` import, which the
// Edge bundler cannot resolve), degrading to in-memory fallbacks off-Node.
// `nodejs_compat` stays enabled for the Node APIs the runtime provides
// (see wrangler.toml / DEPLOYMENT.md).
export const runtime = "edge";

export default async function DemoPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdemo");
  return <RiskAwareDemo />;
}
