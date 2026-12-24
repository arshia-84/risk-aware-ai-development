import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Server-only packages are loaded with Node's resolver instead of being
  // bundled. Required from Phase 3 on: the approval routes import the BullMQ
  // queue (best-effort enqueue) and Prisma, and bullmq ships optional
  // `@valkey/valkey-glide` imports that webpack tries to resolve.
  serverExternalPackages: [
    "bullmq",
    "ioredis",
    "@prisma/client",
    "web-tree-sitter",
    "tree-sitter-typescript",
  ],
};

export default nextConfig;
