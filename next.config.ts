import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Phase 0 scaffold only. Transpile / experimental flags for MVP features
  // (monaco, bullmq worker, auth) will be added in later phases.
};

export default nextConfig;
