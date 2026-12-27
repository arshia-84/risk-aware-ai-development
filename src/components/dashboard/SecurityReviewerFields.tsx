"use client";

// Phase P2: "Security reviewer" choice shared by the new-analysis form and
// the project-detail reviewer section.
//
//   * "self"    — I will handle approvals myself (any signed-in project owner
//                 may pick this — it is the owner's decision; the choice is the
//                 consent that designates them as the HIGH-risk approver).
//   * "request" — Request another reviewer: their unique `@username` is
//                 REQUIRED, plus an optional message (max 1000 chars).
//   * "later"   — neither picked yet (the form default); submitting without a
//                 choice simply sends no request, and one can be sent later
//                 from the project page.

import React from "react";
/** Mirrors REVIEW_MESSAGE_MAX_LENGTH in lib/governance/reviewerRequests.ts (kept local so this client component stays bundle-light). */
const REVIEW_MESSAGE_MAX_LENGTH = 1_000;

export type ReviewerChoice = "self" | "request" | "later";

export interface SecurityReviewerFieldsProps {
  idPrefix: string;
  choice: ReviewerChoice;
  onChoiceChange: (choice: ReviewerChoice) => void;
  username: string;
  onUsernameChange: (value: string) => void;
  message: string;
  onMessageChange: (value: string) => void;
  canSelfReview: boolean;
  currentUsername?: string | null;
}

const inputClass =
  "mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b111c] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-400";

export function SecurityReviewerFields({
  idPrefix,
  choice,
  onChoiceChange,
  username,
  onUsernameChange,
  message,
  onMessageChange,
  canSelfReview,
  currentUsername,
}: SecurityReviewerFieldsProps) {
  return (
    <fieldset className="space-y-3" data-testid="security-reviewer-fields">
      <legend className="text-xs font-medium text-slate-300">
        Security reviewer{" "}
        <span className="text-slate-500">(who approves HIGH-risk tasks)</span>
      </legend>

      <label
        className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${
          choice === "self" ? "border-sky-500/50 bg-sky-500/10" : "border-slate-800 bg-slate-900/40"
        } ${canSelfReview ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}
      >
        <input
          type="radio"
          name={`${idPrefix}-reviewer-choice`}
          value="self"
          checked={choice === "self"}
          disabled={!canSelfReview}
          onChange={() => onChoiceChange("self")}
          className="mt-0.5 accent-sky-400"
        />
        <span>
          <span className="block text-sm font-medium text-slate-100">I will handle approvals myself</span>
          <span className="mt-0.5 block text-[11px] text-slate-400">
            {canSelfReview
              ? currentUsername
                ? `You (${`@${currentUsername}`}) become the designated approver for HIGH-risk tasks. This is your decision as the project owner.`
                : "You become the designated approver for HIGH-risk tasks. This is your decision as the project owner."
              : "Self-approval is unavailable for this project — ask another reviewer by username instead."}
          </span>
        </span>
      </label>

      <label
        className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${
          choice === "request" ? "border-sky-500/50 bg-sky-500/10" : "border-slate-800 bg-slate-900/40"
        } cursor-pointer`}
      >
        <input
          type="radio"
          name={`${idPrefix}-reviewer-choice`}
          value="request"
          checked={choice === "request"}
          onChange={() => onChoiceChange("request")}
          className="mt-0.5 accent-sky-400"
        />
        <span>
          <span className="block text-sm font-medium text-slate-100">Request another reviewer</span>
          <span className="mt-0.5 block text-[11px] text-slate-400">
            Enter any existing user&apos;s username — a security reviewer, an admin, or a developer (they must opt in
            before they can accept). They will get the request in their inbox.
          </span>
        </span>
      </label>

      {choice === "request" && (
        <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/40 p-3">
          <div>
            <label htmlFor={`${idPrefix}-reviewer-username`} className="text-xs font-medium text-slate-300">
              Security reviewer username <span className="text-rose-300">(required)</span>
            </label>
            <input
              id={`${idPrefix}-reviewer-username`}
              value={username}
              onChange={(event) => onUsernameChange(event.target.value.replace(/^@/, ""))}
              maxLength={64}
              placeholder="e.g. reviewer"
              autoComplete="off"
              className={inputClass}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              The exact handle they signed up with (without the @). A developer account must tick the opt-in
              checkbox before accepting.
            </p>
          </div>
          <div>
            <label htmlFor={`${idPrefix}-reviewer-message`} className="text-xs font-medium text-slate-300">
              Message <span className="text-slate-500">(optional)</span>
            </label>
            <textarea
              id={`${idPrefix}-reviewer-message`}
              value={message}
              onChange={(event) => onMessageChange(event.target.value)}
              rows={3}
              maxLength={REVIEW_MESSAGE_MAX_LENGTH}
              placeholder="Anything they should know before reviewing…"
              className={inputClass}
            />
            <p className="mt-1 text-right text-[11px] text-slate-500">
              {message.length}/{REVIEW_MESSAGE_MAX_LENGTH}
            </p>
          </div>
        </div>
      )}
    </fieldset>
  );
}

export default SecurityReviewerFields;
