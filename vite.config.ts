import { readFileSync } from "node:fs";

import { cloudflare } from "@cloudflare/vite-plugin";
import type { PluginConfig } from "@cloudflare/vite-plugin";
import { NodeServices } from "@effect/platform-node";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { Effect, FileSystem, Path } from "effect";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";

const NOTICES = "THIRD_PARTY_NOTICES.md";
const PACKAGE_LICENSES = "PACKAGE_LICENSES.md";

const licenses: Plugin = {
  name: "openhawk:licenses",
  applyToEnvironment: (environment) => environment.name === "ssr",
  generateBundle() {
    for (const fileName of ["LICENSE", NOTICES]) {
      this.emitFile({
        type: "asset",
        fileName,
        source: readFileSync(fileName, "utf8"),
      });
    }
  },
};

const POSTHOG_JS_LICENSE = "LICENSE.txt";

const POSTHOG_JS_HEADERS = {
  "Cache-Control": "public, max-age=300",
  Link: `</static/${POSTHOG_JS_LICENSE}>; rel="license", </static/${NOTICES}>; rel="license"`,
  "Access-Control-Allow-Origin": "*",
};

const POSTHOG_JS_PATH = /^\/static\/(?:[^/?]+\/)?(?<file>[^/?]+)(?:\?.*)?$/u;

const posthogJsFiles = Effect.gen(function* posthogJsFiles() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const posthogJs = path.join(import.meta.dirname, "node_modules/posthog-js");
  const dist = path.join(posthogJs, "dist");
  const scripts = yield* Effect.forEach(
    (yield* fs.readDirectory(dist)).filter((name) => name.endsWith(".js")),
    (name) =>
      Effect.map(
        fs.readFile(path.join(dist, name)),
        (bytes) => [name, bytes] as const,
      ),
  );
  const license = yield* fs.readFile(path.join(posthogJs, "LICENSE"));
  const notices = yield* fs.readFile(path.join(import.meta.dirname, NOTICES));
  return new Map<string, Uint8Array>([
    ...scripts,
    [POSTHOG_JS_LICENSE, license],
    [NOTICES, notices],
  ]);
}).pipe(Effect.provide(NodeServices.layer));

const posthogJsStatic: Plugin = {
  name: "openhawk:posthog-js-static",
  applyToEnvironment: (environment) => environment.name === "client",
  async generateBundle() {
    for (const [name, source] of await Effect.runPromise(posthogJsFiles)) {
      this.emitFile({ type: "asset", fileName: `static/${name}`, source });
    }
    this.emitFile({
      type: "asset",
      fileName: "_headers",
      source: `/static/*\n${Object.entries(POSTHOG_JS_HEADERS)
        .map(([name, value]) => `  ${name}: ${value}\n`)
        .join("")}`,
    });
    this.emitFile({
      type: "asset",
      fileName: "_redirects",
      source: "/static/:version/:file /static/:file 200\n",
    });
  },
};

const posthogJsStaticDev: Plugin = {
  name: "openhawk:posthog-js-static-dev",
  apply: "serve",
  async configureServer(server) {
    const files = await Effect.runPromise(posthogJsFiles);
    server.middlewares.use((request, response, next) => {
      const file = POSTHOG_JS_PATH.exec(request.url ?? "")?.groups?.["file"];
      const bytes = file === undefined ? undefined : files.get(file);
      if (file === undefined || bytes === undefined) {
        next();
        return;
      }
      response.writeHead(200, {
        ...POSTHOG_JS_HEADERS,
        "Content-Type": file.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : "text/plain; charset=utf-8",
      });
      response.end(bytes);
    });
  },
};

export const openhawkVite = (
  worker: Pick<PluginConfig, "config" | "persistState">,
) =>
  defineConfig({
    server: {
      host: "127.0.0.1",
      port: Number(process.env["PORT"] ?? 3001),
      strictPort: true,
    },
    environments: {
      client: {
        build: { license: { fileName: `static/${PACKAGE_LICENSES}` } },
      },
      ssr: {
        build: { license: { fileName: PACKAGE_LICENSES }, sourcemap: "hidden" },
      },
    },
    plugins: [
      cloudflare({
        viteEnvironment: { name: "ssr" },
        remoteBindings: false,
        ...worker,
      }),
      tsConfigPaths(),
      tanstackStart(),
      viteReact(),
      tailwindcss(),
      licenses,
      posthogJsStatic,
      posthogJsStaticDev,
    ],
  });

export default openhawkVite({});
