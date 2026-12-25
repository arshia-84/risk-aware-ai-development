// /demo (Phase 6): REQUIRES a session. Middleware redirects anonymous requests to
// /login?callbackUrl=/demo; this server-side check is defence in depth.
import { redirect } from "next/navigation";
import RiskAwareDemo from "@/components/RiskAwareDemo";
import { auth } from "@lib/auth/nextauth";

export default async function DemoPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2Fdemo");
  return <RiskAwareDemo />;
}
