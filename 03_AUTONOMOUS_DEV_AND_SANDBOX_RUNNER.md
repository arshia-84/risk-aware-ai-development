# Task 03: Tiered Autonomous Code Generation & Sandboxed Testing

## Objective
Implement the execution worker that automatically builds and tests Low-Risk tasks while intercepting High-Risk tasks.

## Tasks
- [ ] Set up BullMQ worker (`workers/devWorker.ts`) listening for `START_DEVELOPMENT` jobs.
- [ ] Implement **Autonomy Router**:
  - If `riskTier === 'HIGH'` and `autonomyState !== 'APPROVED'`: transition state to `BLOCKED_APPROVAL`, log interception event, and halt execution.
  - If `riskTier === 'LOW'` or (`riskTier === 'HIGH'` and `autonomyState === 'APPROVED'`): proceed to code synthesis.
- [ ] Build **Code & Test Synthesizer** (`lib/ai/codeGenerator.ts`):
  - Generates production module code + Vitest/Jest unit tests.
  - Injects mandatory security guardrails into the prompt if the task was previously `HIGH` risk (e.g., idempotency keys, webhook signature checks, parameterized queries).
- [ ] Build **Isolated Test Sandbox** (`lib/sandbox/runner.ts`):
  - Executes generated tests inside a resource-limited container/VM with network egress disabled.
  - Captures `stdout`, `stderr`, exit code, and coverage metrics.
- [ ] Add optional **GitHub Integration** (`lib/vcs/github.ts`) via Octokit to push branches and open PRs with risk metadata labels.
