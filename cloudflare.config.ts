import { everyAppWorker } from "@every-app/sdk/cloudflare";
import { defineConfig } from "cf/config";

import { HOUSEKEEPING_CRON, PROCESSING_CRON } from "./config-values.gen.ts";
import manifest, { manifests } from "./everyapp.config.ts";
import * as entrypoint from "./src/server.ts" with { type: "cf-worker" };
import * as standaloneEntrypoint from "./src/standalone.ts" with { type: "cf-worker" };

export default defineConfig((ctx) => {
  const standalone = ctx.mode === "install";
  return {
    worker: everyAppWorker({
      manifest: standalone ? manifests.d1 : manifest,
      entrypoint: standalone ? standaloneEntrypoint : entrypoint,
      ctx: standalone ? { ...ctx, mode: "development" } : ctx,
      compatibilityFlags: ["enable_request_signal"],
      crons: [PROCESSING_CRON, HOUSEKEEPING_CRON],
    }),
  };
});
