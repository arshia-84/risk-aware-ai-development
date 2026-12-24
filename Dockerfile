# Risk-Aware AI Development — production images (Phase 5).
#
# Targets:
#   runner  Next.js standalone server  (docker build --target runner -t raad-app .)
#   worker  BullMQ development worker (docker build --target worker -t raad-worker .)
#
# `--legacy-peer-deps` is required because @testing-library/jest-dom@8 declares
# a peer range that conflicts with the pinned vitest@4 (pre-existing repo
# conflict, unrelated to this image). Remove once the test deps are realigned.
#
# NOTE: `prisma generate` needs network access to binaries.prisma.sh during
# the image build (same limitation documented in PHASE_5_NOTES.md). Build the
# image where that CDN is reachable; the runtime itself needs no downloads.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --legacy-peer-deps

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
# Belt-and-braces alongside outputFileTracingIncludes in next.config.ts:
# Tree-sitter grammar WASM loaded at runtime by the sandbox static checker.
COPY --from=builder /app/node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm ./node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm
COPY --from=builder /app/node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm ./node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]

FROM node:22-alpine AS worker
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S nodejs && adduser -S nodejs -G nodejs
COPY --from=deps /app/node_modules ./node_modules
COPY . .
USER nodejs
CMD ["npx", "tsx", "src/workers/devWorker.ts"]
