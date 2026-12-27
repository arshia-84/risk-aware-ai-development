"use client";

// Account creation (Phase 6): POST /api/auth/signup, then automatic sign-in and
// redirect to /dashboard. Client validation mirrors the server schema.
import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";
import {
  firstIssueByField,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  signupSchema,
} from "@lib/auth/validation";
import { AuthAlert, AuthField, authInputClass, authPrimaryButtonClass } from "./AuthLayout";

type SignupErrorBody = { code?: string; error?: string; issues?: string[] };

export function SignupForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = signupSchema.safeParse({ name, email, username, password });
    if (!parsed.success) {
      setFieldErrors(firstIssueByField(parsed.error));
      return;
    }
    setFieldErrors({});
    setPending(true);
    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as SignupErrorBody | null;
        if (response.status === 409 && body?.code === "USERNAME_TAKEN") {
          setFieldErrors({ username: "This username is already taken. Pick another one." });
        } else if (response.status === 409) {
          setFieldErrors({ email: "An account with this email already exists. Sign in instead." });
        } else if (response.status === 429) {
          setFormError("Too many attempts. Wait a minute and try again.");
        } else if (response.status === 503) {
          setFormError("Account storage is unavailable right now. Please try again later.");
        } else if (response.status === 400 && body?.issues?.length) {
          setFormError(body.issues.join(" "));
        } else {
          setFormError("We could not create your account. Please try again.");
        }
        return;
      }

      // Account created: sign in with the same credentials, then go to the dashboard.
      const result = await signIn("credentials", { email: parsed.data.email, password, redirect: false });
      if (!result || result.error) {
        router.replace("/login?message=account-created");
        return;
      }
      router.replace("/dashboard");
      router.refresh();
    } catch {
      setFormError("Could not reach the server. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4" aria-label="Create account">
      {formError && <AuthAlert tone="error">{formError}</AuthAlert>}

      <AuthField id="signup-name" label="Name (optional)" error={fieldErrors.name}>
        <input
          id="signup-name"
          name="name"
          type="text"
          autoComplete="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(fieldErrors.name)}
          className={authInputClass}
          maxLength={120}
        />
      </AuthField>

      <AuthField
        id="signup-username"
        label="Username"
        error={fieldErrors.username}
        hint={fieldErrors.username ? undefined : `Unique handle, ${USERNAME_MIN_LENGTH}–${USERNAME_MAX_LENGTH} characters.`}
      >
        <input
          id="signup-username"
          name="username"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          aria-invalid={Boolean(fieldErrors.username)}
          aria-describedby={fieldErrors.username ? "signup-username-error" : "signup-username-hint"}
          className={authInputClass}
          placeholder="ada-lovelace"
          maxLength={USERNAME_MAX_LENGTH}
          required
        />
      </AuthField>

      <AuthField id="signup-email" label="Email" error={fieldErrors.email}>
        <input
          id="signup-email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "signup-email-error" : undefined}
          className={authInputClass}
          placeholder="you@company.com"
          required
        />
      </AuthField>

      <AuthField
        id="signup-password"
        label="Password"
        error={fieldErrors.password}
        hint={fieldErrors.password ? undefined : `At least ${PASSWORD_MIN_LENGTH} characters.`}
      >
        <input
          id="signup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={fieldErrors.password ? "signup-password-error" : "signup-password-hint"}
          className={authInputClass}
          required
        />
      </AuthField>

      <button type="submit" disabled={pending} className={authPrimaryButtonClass}>
        {pending ? "Creating account…" : "Create account"}
      </button>

      <p className="text-center text-xs text-slate-500">
        New accounts start as <span className="font-mono text-slate-300">developer</span>. Elevated roles are assigned by an
        administrator.{" "}
        <Link href="/login" className="text-cyan-300 underline-offset-2 hover:underline">
          Already have an account?
        </Link>
      </p>
    </form>
  );
}
