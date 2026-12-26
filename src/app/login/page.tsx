import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";
import { safeCallbackPath } from "@lib/auth/redirect";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { LoginForm } from "@/components/auth/LoginForm";

// Cloudflare Workers deployment via @opennextjs/cloudflare (OpenNext, see
// DEPLOYMENT.md): routes/pages run on the Node.js runtime provided by the
// `nodejs_compat` flag. OpenNext does not support the Edge runtime, so this
// file deliberately does NOT opt into the Edge runtime.
// Prisma (client engine + Neon adapter, lib/prisma.ts), bcryptjs and the
// lazily-loaded Node builtins (lib/nodeBuiltins.ts) work under that runtime,
// degrading to in-memory fallbacks where a builtin is unavailable.

export const metadata = { title: "Sign in · Risk-Aware AI Development" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const callbackUrl = safeCallbackPath(params.callbackUrl);

  const session = await auth();
  if (session?.user) redirect(callbackUrl);

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Sign in with your email and password to open the risk workspace."
      footer={
        <>
          No account yet?{" "}
          <Link href="/signup" className="text-cyan-300 underline-offset-2 hover:underline">
            Create one
          </Link>
        </>
      }
    >
      <LoginForm
        callbackUrl={callbackUrl}
        initialError={first(params.error)}
        initialMessage={first(params.message)}
      />
    </AuthLayout>
  );
}
