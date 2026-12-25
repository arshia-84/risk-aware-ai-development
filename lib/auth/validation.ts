// Shared Zod schemas for signup and login (Phase 6).
//
// The SAME schemas run in the browser (instant field feedback) and on the server
// (the authoritative check). Client-side checks are a UX convenience only.

import { z } from "zod";

export const EMAIL_MAX_LENGTH = 254;
export const NAME_MAX_LENGTH = 120;
export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt uses at most 72 bytes of input; longer passwords are rejected, not truncated. */
export const PASSWORD_MAX_BYTES = 72;

export function normalizeEmail(value: string): string {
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

const nameField = z
  .string()
  .trim()
  .max(NAME_MAX_LENGTH, `Name must be at most ${NAME_MAX_LENGTH} characters.`)
  .optional()
  .transform((value) => (value ? value : undefined));

export const signupSchema = z.object({
  email: emailField,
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
