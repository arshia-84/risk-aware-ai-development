"use client";

// Email + password sign-in (Phase 6). Client-side validation uses the same Zod
// schema as the server; the server decides whether the credentials are valid.
import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";
import { firstIssueByField, loginSchema } from "@lib/auth/validation";
import { AuthAlert, AuthField, authInputClass, authPrimaryButtonClass } from "./AuthLayout";

const INVALID_CREDENTIALS = "Invalid email or password.";

function initialErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return code === "CredentialsSignin" ? INVALID_CREDENTIALS : "Sign-in failed. Please try again.";
}

export function LoginForm({
  callbackUrl,
  initialError,
  initialMessage,
}: {
  callbackUrl: string;
  initialError?: string;
  initialMessage?: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(initialErrorMessage(initialError));
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFieldErrors(firstIssueByField(parsed.error));
      return;
    }
    setFieldErrors({});
    setPending(true);
    try {
      const result = await signIn("credentials", {
        email: parsed.data.email,
        password,
        redirect: false,
      });
      if (!result || result.error) {
        // Also covers rate limiting: the server answers 429 and Auth.js reports no session.
        setFormError(`${INVALID_CREDENTIALS} If you have made several attempts, wait a minute and try again.`);
        return;
      }
      router.replace(callbackUrl);
      router.refresh();
    } catch {
      setFormError("Could not reach the sign-in service. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4" aria-label="Sign in">
      {initialMessage === "account-created" && !formError && (
        <AuthAlert tone="info">Your account is ready. Sign in to continue.</AuthAlert>
      )}
      {formError && <AuthAlert tone="error">{formError}</AuthAlert>}

      <AuthField id="login-email" label="Email" error={fieldErrors.email}>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
          className={authInputClass}
          placeholder="you@company.com"
          required
        />
      </AuthField>

      <AuthField id="login-password" label="Password" error={fieldErrors.password}>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={fieldErrors.password ? "login-password-error" : undefined}
          className={authInputClass}
          required
        />
      </AuthField>

      <button type="submit" disabled={pending} className={authPrimaryButtonClass}>
        {pending ? "Signing in…" : "Sign in"}
      </button>

      <p className="text-center text-xs text-slate-500">
        Need an account?{" "}
        <Link href="/signup" className="text-cyan-300 underline-offset-2 hover:underline">
          Create one
        </Link>
      </p>
    </form>
  );
}
