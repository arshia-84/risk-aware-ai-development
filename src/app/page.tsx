// Root route (Phase 6): the risk workspace. Requires a session; middleware and this
// server-side check both redirect anonymous visitors to /login.
import { redirect } from "next/navigation";
import RiskAwareDemo from "@/components/RiskAwareDemo";
import { auth } from "@lib/auth/nextauth";

export default async function HomePage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=%2F");
  return <RiskAwareDemo />;
}
