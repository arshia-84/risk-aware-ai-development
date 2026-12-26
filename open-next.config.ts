import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// OpenNext adapter configuration for the Cloudflare Workers deployment
// (see DEPLOYMENT.md, "Option C — Cloudflare Workers + Neon").
//
// The app does not use ISR/on-demand revalidation (no `revalidate` exports;
// every API route is `force-dynamic` and the pages render per-request or are
// prerendered once), so the incremental cache only needs to serve the
// prerendered build output from Workers Static Assets — no R2/KV bucket has
// to be provisioned. If ISR is ever introduced, switch `incrementalCache` to
// `r2IncrementalCache` from
// `@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache`
// and add the matching `NEXT_INC_CACHE_R2_BUCKET` binding to wrangler.jsonc.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
});
