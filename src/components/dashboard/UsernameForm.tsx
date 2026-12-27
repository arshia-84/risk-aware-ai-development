"use client";

// Phase P4: "Username" section of /dashboard/settings.
//
// The handle is unique and is what people type to address a reviewer request
// to you (`@username`), so it is editable here with the same rules as signup:
// trimmed, 3–30 characters of letters/digits/`.`/`_`/`-`, stored lowercase.
//
// After a successful save the client updates the NextAuth session
// (`useSession().update({ username })`) so the account header and any later
// `@username` addressing show the new handle without a hard reload. Existing
// review requests keep the old handle as a historical snapshot — the note
// below says so.

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { CheckCircle2, Loader2, UserRound } from "lucide-react";
import { ApiClientError, updateUsernameApi } from "@/lib/clientApi";

export interface UsernameFormProps {
  /** Handle currently on the account (`null` for a legacy row without one). */
  currentUsername: string | null;
  fetcher?: typeof fetch;
  onChanged?: (username: string) => void;
}

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,30}$/;

/** Client-side mirror of lib/auth/validation.ts usernameUpdateSchema. */
export function validateUsernameInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Enter a username.";
  if (trimmed.length < 3) return "Username must be at least 3 characters.";
  if (trimmed.length > 30) return "Username must be at most 30 characters.";
  if (!USERNAME_PATTERN.test(trimmed)) return "Use only letters, digits, dots, underscores or dashes (3–30 characters).";
  return null;
}

export function UsernameForm({ currentUsername, fetcher, onChanged }: UsernameFormProps) {
  const router = useRouter();
  const { update } = useSession();
  const [value, setValue] = useState(currentUsername ?? "");
  const [saved, setSaved] = useState<string | null>(currentUsername);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    const invalid = validateUsernameInput(value);
    if (invalid) {
      setError(invalid);
      return;
    }

    setBusy(true);
    try {
      const result = await updateUsernameApi(value.trim(), { fetcher });
      setSaved(result.username);
      setValue(result.username);
      setNotice(`Username updated to @${result.username}.`);
      onChanged?.(result.username);
      // Refresh the session token so the nav/account menu shows the new handle.
      try {
        await update?.({ username: result.username });
      } catch {
        // A failed session refresh must not hide the successful save.
      }
      router.refresh();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "USERNAME_TAKEN") {
        setError(`@${value.trim().toLowerCase()} is already taken. Choose another username.`);
      } else {
        setError(err instanceof Error ? err.message : "Could not change your username.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Username" className="glass-card p-5" data-testid="username-settings">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
        <UserRound className="h-4 w-4 text-sky-300" aria-hidden />
        Username
      </h2>

      <p className="mt-2 text-sm text-slate-400">
        Current username:{" "}
        <span className="font-mono text-slate-100" data-testid="current-username">
          {saved ? `@${saved}` : "—"}
        </span>
      </p>

      <form onSubmit={(event) => void handleSubmit(event)} className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor="settings-username" className="text-xs font-medium text-slate-300">
            New username
          </label>
          <div className="mt-1.5 flex items-center rounded-lg border border-slate-700 bg-[#0b111c] px-3 focus-within:border-sky-400">
            <span aria-hidden="true" className="text-sm text-slate-500">
              @
            </span>
            <input
              id="settings-username"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError(null);
                setNotice(null);
              }}
              maxLength={30}
              autoComplete="off"
              spellCheck={false}
              placeholder="your-handle"
              className="w-full bg-transparent px-1 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
          Save username
        </button>
      </form>

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}

      <p className="mt-3 text-xs text-slate-500">
        Letters, digits, dots, underscores and dashes — 3 to 30 characters, stored lowercase. Changing your username
        affects future reviewer requests: existing requests keep the username they were addressed to, and your inbox
        matches accepted requests by account, so your history follows you.
      </p>
    </section>
  );
}

export default UsernameForm;
