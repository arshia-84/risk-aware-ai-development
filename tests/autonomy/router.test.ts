import { describe, expect, it } from "vitest";
import { routeAutonomy } from "../../lib/autonomy/router";

describe("autonomy router", () => {
  it("routes LOW to generation and verification without review", () => {
    expect(routeAutonomy({ riskTier: "LOW" })).toEqual({ action: "GENERATE_AND_VERIFY", generate: true, verify: true, requirePeerReview: false, enqueueHumanApproval: false, state: "RUNNING" });
  });

  it("routes MEDIUM to generation, verification and mandatory peer review", () => {
    expect(routeAutonomy({ riskTier: "MEDIUM", autonomyState: "PENDING" })).toEqual({ action: "GENERATE_FOR_PEER_REVIEW", generate: true, verify: true, requirePeerReview: true, enqueueHumanApproval: false, state: "RUNNING" });
  });

  it.each([undefined, "PENDING", "RUNNING", "BLOCKED_APPROVAL", "PEER_REVIEW"] as const)("intercepts HIGH risk with state %s before generation", (autonomyState) => {
    expect(routeAutonomy({ riskTier: "HIGH", autonomyState })).toEqual({ action: "HUMAN_APPROVAL_GATE", generate: false, verify: false, requirePeerReview: false, enqueueHumanApproval: true, state: "BLOCKED_APPROVAL" });
  });

  it("allows a HIGH task only when a trusted approval state is supplied", () => {
    expect(routeAutonomy({ riskTier: "HIGH", autonomyState: "APPROVED" })).toEqual({ action: "GENERATE_AND_VERIFY", generate: true, verify: true, requirePeerReview: false, enqueueHumanApproval: false, state: "RUNNING" });
  });

  it("does not reopen a rejected HIGH task", () => {
    expect(routeAutonomy({ riskTier: "HIGH", autonomyState: "REJECTED" })).toEqual({ action: "HALT", generate: false, verify: false, requirePeerReview: false, enqueueHumanApproval: false, state: "REJECTED" });
  });
});
