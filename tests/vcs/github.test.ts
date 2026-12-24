import { describe, expect, it, vi } from "vitest";
import {
  buildBranchName,
  buildPullRequestBody,
  createTaskPullRequest,
  evaluatePrPolicy,
  getVcsConfigStatus,
  isConfiguredGithubToken,
  parseGitHubRepo,
  type OctokitLike,
  type TaskPrInput,
} from "@lib/vcs/github";

function createMockOctokit(overrides?: {
  onGetRef?: () => Promise<{ data: { object: { sha: string } } }>;
  onCreatePull?: (params: {
    owner: string;
    repo: string;
    title: string;
    head: string;
    base: string;
    body: string;
    draft: boolean;
  }) => Promise<{ data: { number: number; html_url: string; draft?: boolean | null; title?: string } }>;
  onAddLabels?: () => Promise<unknown>;
}) {
  const getRef = vi.fn(
    overrides?.onGetRef ?? (async () => ({ data: { object: { sha: "base-sha-111" } } })),
  );
  const getCommit = vi.fn(async () => ({ data: { tree: { sha: "base-tree-222" } } }));
  const createBlob = vi.fn(async (params: { content: string }) => ({
    data: { sha: `blob-${params.content.length}` },
  }));
  const createTree = vi.fn(async () => ({ data: { sha: "tree-333" } }));
  const createCommit = vi.fn(async () => ({ data: { sha: "commit-sha-444" } }));
  const createRef = vi.fn(async (params: { ref: string; sha: string }) => ({
    data: { ref: params.ref, object: { sha: params.sha } },
  }));
  const createPull = vi.fn(
    overrides?.onCreatePull ??
      (async (params: {
        owner: string;
        repo: string;
        title: string;
        head: string;
        base: string;
        body: string;
        draft: boolean;
      }) => ({
        data: {
          number: 42,
          html_url: `https://github.com/${params.owner}/${params.repo}/pull/42`,
          draft: params.draft,
          title: params.title,
        },
      })),
  );
  const addLabels = vi.fn(overrides?.onAddLabels ?? (async () => ({ data: [] })));

  const octokit: OctokitLike = {
    rest: {
      git: { getRef, getCommit, createBlob, createTree, createCommit, createRef },
      pulls: { create: createPull },
      issues: { addLabels },
    },
  };

  return {
    octokit,
    mocks: { getRef, getCommit, createBlob, createTree, createCommit, createRef, createPull, addLabels },
  };
}

const SAMPLE_FILES = [
  { path: "src/app/(app)/health/page.tsx", content: "export default function Page() { return null; }", kind: "implementation" as const },
];

describe("VCS GitHub integration (lib/vcs/github.ts)", () => {
  describe("configuration & parsing helpers", () => {
    it("detects missing and placeholder tokens cleanly", () => {
      expect(isConfiguredGithubToken(undefined)).toBeNull();
      expect(isConfiguredGithubToken("")).toBeNull();
      expect(isConfiguredGithubToken("   ")).toBeNull();
      expect(isConfiguredGithubToken("ghp_placeholder_replace_me")).toBeNull();
      expect(isConfiguredGithubToken("your-github-token")).toBeNull();
      expect(isConfiguredGithubToken("ghp_realTokenValue12345")).toBe("ghp_realTokenValue12345");
    });

    it("reports explicit unconfigured status when GITHUB_TOKEN is absent", () => {
      const status = getVcsConfigStatus({});
      expect(status.githubConfigured).toBe(false);
      expect(status.reason).toMatch(/GITHUB_TOKEN is missing/i);
      expect(status.defaultRepo).toBeNull();
      expect(status.policies.LOW).toBeTruthy();
      expect(status.policies.MEDIUM).toBeTruthy();
      expect(status.policies.HIGH).toBeTruthy();
    });

    it("parses owner/repo, HTTPS URLs, and SSH git URLs", () => {
      expect(parseGitHubRepo("acme/app")).toEqual({ owner: "acme", repo: "app" });
      expect(parseGitHubRepo("https://github.com/acme/app.git")).toEqual({ owner: "acme", repo: "app" });
      expect(parseGitHubRepo("git@github.com:acme/app.git")).toEqual({ owner: "acme", repo: "app" });
      expect(parseGitHubRepo("invalid")).toBeNull();
    });
  });

  describe("risk-aware PR policy evaluation", () => {
    it("LOW risk -> ready-to-merge PR (draft: false)", () => {
      const decision = evaluatePrPolicy({ riskTier: "LOW", verificationStatus: "PASS" });
      expect(decision.mode).toBe("ready");
      expect(decision.draft).toBe(false);
      expect(decision.blocked).toBe(false);
      expect(decision.readyToMerge).toBe(true);
      expect(decision.requiresPeerReview).toBe(false);
    });

    it("LOW risk with failed verification downgrades to draft requiring review", () => {
      const decision = evaluatePrPolicy({ riskTier: "LOW", verificationStatus: "FAIL" });
      expect(decision.draft).toBe(true);
      expect(decision.readyToMerge).toBe(false);
      expect(decision.requiresPeerReview).toBe(true);
    });

    it("MEDIUM risk -> draft PR requiring peer review", () => {
      const decision = evaluatePrPolicy({ riskTier: "MEDIUM" });
      expect(decision.mode).toBe("peer_review_draft");
      expect(decision.draft).toBe(true);
      expect(decision.blocked).toBe(false);
      expect(decision.readyToMerge).toBe(false);
      expect(decision.requiresPeerReview).toBe(true);
    });

    it("HIGH risk -> blocked until Human Approval Gate clears; unlocked once approved & verified", () => {
      const pending = evaluatePrPolicy({ riskTier: "HIGH", approvalStatus: "PENDING" });
      expect(pending.blocked).toBe(true);
      expect(pending.draft).toBe(true);
      expect(pending.readyToMerge).toBe(false);
      expect(pending.mode).toBe("blocked_awaiting_approval");

      const rejected = evaluatePrPolicy({ riskTier: "HIGH", approvalStatus: "REJECTED" });
      expect(rejected.blocked).toBe(true);
      expect(rejected.mode).toBe("blocked_rejected");

      const approvedVerified = evaluatePrPolicy({
        riskTier: "HIGH",
        approvalStatus: "APPROVED",
        verificationStatus: "PASS",
      });
      expect(approvedVerified.blocked).toBe(false);
      expect(approvedVerified.draft).toBe(false);
      expect(approvedVerified.readyToMerge).toBe(true);
      expect(approvedVerified.mode).toBe("approved_guardrailed");

      const approvedPendingVerif = evaluatePrPolicy({
        riskTier: "HIGH",
        approvalStatus: "APPROVED",
        verificationStatus: "SKIPPED",
      });
      expect(approvedPendingVerif.blocked).toBe(false);
      expect(approvedPendingVerif.draft).toBe(true);
      expect(approvedPendingVerif.readyToMerge).toBe(false);
    });
  });

  describe("createTaskPullRequest with mocked Octokit", () => {
    const baseInput: TaskPrInput = {
      taskId: "task-low-health",
      projectId: "demo-project",
      title: "Add /health endpoint",
      prompt: "Create a lightweight /health endpoint returning JSON status.",
      riskTier: "LOW",
      riskScore: 16,
      whyRisky: "Read-only route with no sensitive data.",
      whatCouldGoWrong: "Minimal risk.",
      recommendedMitigations: ["Keep response payload non-sensitive"],
      verificationStatus: "PASS",
      files: SAMPLE_FILES,
    };

    it("fails gracefully with GITHUB_TOKEN_MISSING when GITHUB_TOKEN is absent or placeholder", async () => {
      const { octokit, mocks } = createMockOctokit();
      const missing = await createTaskPullRequest(
        baseInput,
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "" }, octokit },
      );
      expect(missing.ok).toBe(false);
      expect(missing.status).toBe("missing_token");
      expect(missing.code).toBe("GITHUB_TOKEN_MISSING");
      expect(missing.githubConfigured).toBe(false);
      expect(missing.message).toMatch(/GITHUB_TOKEN is missing/i);
      expect(mocks.createPull).not.toHaveBeenCalled();

      const placeholder = await createTaskPullRequest(
        baseInput,
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_placeholder_replace_me" }, octokit },
      );
      expect(placeholder.ok).toBe(false);
      expect(placeholder.code).toBe("GITHUB_TOKEN_MISSING");
    });

    it("blocks HIGH risk PR creation when Human Approval Gate has not cleared", async () => {
      const { octokit, mocks } = createMockOctokit();
      const result = await createTaskPullRequest(
        {
          ...baseInput,
          taskId: "task-high-auth",
          title: "Implement JWT authentication",
          riskTier: "HIGH",
          riskScore: 88,
          approvalStatus: "PENDING",
        },
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit },
      );
      expect(result.ok).toBe(false);
      expect(result.status).toBe("blocked");
      expect(result.code).toBe("HUMAN_APPROVAL_REQUIRED");
      expect(result.pr).toBeNull();
      expect(mocks.createPull).not.toHaveBeenCalled();
    });

    it("blocks PR creation completely for a REJECTED HIGH risk task even with openBlockedDraftPr", async () => {
      const { octokit, mocks } = createMockOctokit();
      const result = await createTaskPullRequest(
        {
          ...baseInput,
          taskId: "task-high-rejected",
          title: "Implement JWT authentication",
          riskTier: "HIGH",
          approvalStatus: "REJECTED",
        },
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit, openBlockedDraftPr: true },
      );
      expect(result.ok).toBe(false);
      expect(result.code).toBe("TASK_REJECTED");
      expect(mocks.createPull).not.toHaveBeenCalled();
    });

    it("opens a ready-to-merge PR (draft: false) for LOW risk task", async () => {
      const { octokit, mocks } = createMockOctokit();
      const result = await createTaskPullRequest(
        baseInput,
        { owner: "acme", repo: "demo", baseBranch: "main" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit },
      );

      expect(result.ok).toBe(true);
      expect(result.status).toBe("created");
      expect(result.githubConfigured).toBe(true);
      expect(result.pr).toMatchObject({
        number: 42,
        url: "https://github.com/acme/demo/pull/42",
        draft: false,
        baseBranch: "main",
        commitSha: "commit-sha-444",
      });
      expect(result.pr?.branch).toBe(buildBranchName(baseInput));
      expect(mocks.createPull).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: "acme",
          repo: "demo",
          base: "main",
          draft: false,
          title: expect.stringContaining("[LOW]"),
        }),
      );
      expect(mocks.addLabels).toHaveBeenCalledWith(
        expect.objectContaining({
          labels: expect.arrayContaining(["risk:low"]),
        }),
      );
    });

    it("opens a draft PR requiring peer review (draft: true) for MEDIUM risk task", async () => {
      const { octokit, mocks } = createMockOctokit();
      const result = await createTaskPullRequest(
        {
          ...baseInput,
          taskId: "task-med-crud",
          title: "Workspace CRUD endpoints",
          riskTier: "MEDIUM",
          riskScore: 54,
        },
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit },
      );

      expect(result.ok).toBe(true);
      expect(result.pr?.draft).toBe(true);
      expect(result.policy.mode).toBe("peer_review_draft");
      expect(result.policy.requiresPeerReview).toBe(true);
      expect(mocks.createPull).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: true,
          title: expect.stringContaining("[PEER REVIEW]"),
        }),
      );
    });

    it("opens a guardrailed PR with audit provenance once HIGH risk task is APPROVED", async () => {
      const { octokit, mocks } = createMockOctokit();
      const approvedHigh: TaskPrInput = {
        ...baseInput,
        taskId: "task-high-auth",
        title: "JWT Auth Middleware",
        riskTier: "HIGH",
        riskScore: 86,
        approvalStatus: "APPROVED",
        approvalRationale: "Verified RS256 key rotation and CSRF protection.",
        selectedMitigations: ["Use httpOnly secure cookies", "Rotate signing keys"],
        auditEntryId: "aud-101",
        auditEntryHash: "abcdef0123456789abcdef0123456789",
        reviewerEmail: "reviewer@example.com",
        verificationStatus: "PASS",
      };

      const bodyPreview = buildPullRequestBody(approvedHigh, evaluatePrPolicy(approvedHigh));
      expect(bodyPreview).toContain("aud-101");
      expect(bodyPreview).toContain("abcdef0123456789abcdef0123456789");
      expect(bodyPreview).toContain("reviewer@example.com");
      expect(bodyPreview).toContain("- [x] Use httpOnly secure cookies");

      const result = await createTaskPullRequest(
        approvedHigh,
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit },
      );

      expect(result.ok).toBe(true);
      expect(result.pr?.draft).toBe(false);
      expect(result.policy.mode).toBe("approved_guardrailed");
      expect(mocks.createPull).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: false,
          body: expect.stringContaining("abcdef0123456789abcdef0123456789"),
        }),
      );
    });

    it("supports explicit openBlockedDraftPr: true for pending HIGH risk tasks", async () => {
      const { octokit } = createMockOctokit();
      const result = await createTaskPullRequest(
        {
          ...baseInput,
          taskId: "task-high-blocked-draft",
          title: "Admin RBAC Bypass Guard",
          riskTier: "HIGH",
          approvalStatus: "PENDING",
        },
        { owner: "acme", repo: "demo" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit, openBlockedDraftPr: true },
      );
      expect(result.ok).toBe(true);
      expect(result.pr?.draft).toBe(true);
      expect(result.policy.blocked).toBe(true);
      expect(result.message).toMatch(/blocked draft PR/i);
    });

    it("returns structured GITHUB_API_ERROR without throwing when Octokit fails", async () => {
      const { octokit } = createMockOctokit({
        onGetRef: async () => {
          throw new Error("Not Found (branch main)");
        },
      });
      const result = await createTaskPullRequest(
        baseInput,
        { owner: "acme", repo: "nonexistent" },
        { env: { GITHUB_TOKEN: "ghp_valid_test_token" }, octokit },
      );
      expect(result.ok).toBe(false);
      expect(result.status).toBe("github_error");
      expect(result.code).toBe("GITHUB_API_ERROR");
      expect(result.message).toMatch(/Not Found/);
    });
  });
});
