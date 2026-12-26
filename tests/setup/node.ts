// Test-environment AI gate (finalization).
//
// The deterministic mock LLM is honoured ONLY when ALLOW_MOCK_AI=true AND
// NODE_ENV=test (see lib/ai/provider.ts). Vitest runs with NODE_ENV=test;
// this setup file enables the mock for the whole suite. Individual tests
// that verify the fail-loud (503 AI_NOT_CONFIGURED) behaviour stub
// ALLOW_MOCK_AI off explicitly via vi.stubEnv.
(process.env as Record<string, string | undefined>).NODE_ENV = "test";
process.env.ALLOW_MOCK_AI = "true";
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.AI_PROVIDER;
