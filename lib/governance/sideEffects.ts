// Post-decision side effects for the approval gate (spec 04).
//
// Finalization: the BullMQ development queue and trusted-autonomy-state
// integration were removed with the code-generation pipeline — the product's
// output is the governance-signed handoff prompt, and the append-only audit
// ledger entry written by the approval service IS the durable record of the
// decision. This hook therefore reports "nothing queued" explicitly: callers
// (and the UI) must never claim background work was enqueued when it was not.
//
// The `DecisionSideEffects` / `SideEffectReport` shape is preserved so the
// approval service, API responses, and UI contract stay unchanged.

import type { DecisionSideEffects } from "./approvalService";

export interface DevelopmentSideEffectOptions {
  env?: NodeJS.ProcessEnv;
}

const REMOVED_REASON =
  "Development queue removed in finalization: approved tasks are released as governance-signed handoff prompts; no background job is enqueued.";

export function createDevelopmentSideEffects(options: DevelopmentSideEffectOptions = {}): DecisionSideEffects {
  void options; // Accepted for call-site compatibility; nothing is enqueued any more.
  return async () => ({
    enqueue: { attempted: false, queued: false, reason: REMOVED_REASON },
    state: { attempted: false, updated: false, reason: REMOVED_REASON },
    warnings: [],
  });
}
