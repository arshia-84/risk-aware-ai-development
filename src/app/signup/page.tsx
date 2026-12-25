import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@lib/auth/nextauth";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { SignupForm } from "@/components/auth/SignupForm";

export const metadata = { title: "Create account · Risk-Aware AI Development" };

export default async function SignupPage() {
  const session = await auth();
  if (session?.user) redirect("/dashboard");

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Sign up to analyze projects and track approvals in the audit ledger."
      footer={
        <>
          Already registered?{" "}
          <Link href="/login" className="text-cyan-300 underline-offset-2 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <SignupForm />
    </AuthLayout>
  );
}
