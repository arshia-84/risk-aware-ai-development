import type { AutonomyRoute, AutonomyState, RiskTier } from "./types";

export interface AutonomyInput {
  riskTier: RiskTier;
  /** Only a trusted, persisted approval should supply APPROVED for HIGH risk. */
  autonomyState?: AutonomyState;
}

/** Pure routing decision. No generation or side effects are performed here. */
export function routeAutonomy({ riskTier, autonomyState }: AutonomyInput): AutonomyRoute {
  if (riskTier === "HIGH") {
    if (autonomyState === "REJECTED") {
      return {
        action: "HALT",
        generate: false,
        verify: false,
        requirePeerReview: false,
        enqueueHumanApproval: false,
        state: "REJECTED",
      };
    }
    if (autonomyState === "APPROVED") {
      return {
        action: "GENERATE_AND_VERIFY",
        generate: true,
        verify: true,
        requirePeerReview: false,
        enqueueHumanApproval: false,
        state: "RUNNING",
      };
    }
    return {
      action: "HUMAN_APPROVAL_GATE",
      generate: false,
      verify: false,
      requirePeerReview: false,
      enqueueHumanApproval: true,
      state: "BLOCKED_APPROVAL",
    };
  }

  if (riskTier === "MEDIUM") {
    return {
      action: "GENERATE_FOR_PEER_REVIEW",
      generate: true,
      verify: true,
      requirePeerReview: true,
      enqueueHumanApproval: false,
      state: "RUNNING",
    };
  }

  return {
    action: "GENERATE_AND_VERIFY",
    generate: true,
    verify: true,
    requirePeerReview: false,
    enqueueHumanApproval: false,
    state: "RUNNING",
  };
}

export const routeTask = routeAutonomy;
