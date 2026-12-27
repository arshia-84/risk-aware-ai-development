// Shared Zod schemas for signup and login (Phase 6).
//
// The SAME schemas run in the browser (instant field feedback) and on the server
// (the authoritative check). Client-side checks are a UX convenience only.

import { z } from "zod";

export const EMAIL_MAX_LENGTH = 254;
export const NAME_MAX_LENGTH = 120;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;
/** Lowercase handle: letters, digits, and `.`/`_`/`-` between them. */
export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt uses at most 72 bytes of input; longer passwords are rejected, not truncated. */
export const PASSWORD_MAX_BYTES = 72;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Phase P1: usernames are case-insensitive handles stored lowercase. */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

const emailField = z
  .string({ required_error: "Email is required." })
  .trim()
  .min(1, "Email is required.")
  .max(EMAIL_MAX_LENGTH, "Email is too long.")
  .transform(normalizeEmail)
  .pipe(z.string().email("Enter a valid email address."));

const signupPasswordField = z
  .string({ required_error: "Password is required." })
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(256, "Password is too long.")
  .refine(
    (value) => new TextEncoder().encode(value).length <= PASSWORD_MAX_BYTES,
    `Password must be at most ${PASSWORD_MAX_BYTES} bytes.`,
  );

// Phase P1: required for every new signup, unique in the database
// (`User.username @unique`). Legacy rows without a username stay valid.
const usernameField = z
  .string({ required_error: "Username is required." })
  .trim()
  .min(USERNAME_MIN_LENGTH, `Username must be at least ${USERNAME_MIN_LENGTH} characters.`)
  .max(USERNAME_MAX_LENGTH, `Username must be at most ${USERNAME_MAX_LENGTH} characters.`)
  .transform(normalizeUsername)
  .refine(
    (value) => USERNAME_PATTERN.test(value),
    "Use only lowercase letters, digits, dots, underscores or dashes (starting and ending with a letter or digit).",
  );

const nameField = z
  .string()
  .trim()
  .max(NAME_MAX_LENGTH, `Name must be at most ${NAME_MAX_LENGTH} characters.`)
  .optional()
  .transform((value) => (value ? value : undefined));

export const signupSchema = z.object({
  email: emailField,
  username: usernameField,
  password: signupPasswordField,
  name: nameField,
});

export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: emailField,
  // Existing passwords are never re-validated for length at login: only the
  // bcrypt byte ceiling matters, so an over-long input can never match.
  password: z.string({ required_error: "Password is required." }).min(1, "Password is required.").max(256),
});

export type LoginInput = z.infer<typeof loginSchema>;

/** First message per top-level field, for inline form errors. */
export function firstIssueByField(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    if (!(field in errors)) errors[field] = issue.message;
  }
  return errors;
}
