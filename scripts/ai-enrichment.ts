import { Effect, FileSystem, Path } from "effect";
import { build } from "vite";
import type { Plugin } from "vite";

import { runScript, ScriptFailure } from "./script-main.ts";

const COMMIT = "e7c708656764ec5d10184904fcf3ee5e1dc626dd";
const OUT = "src/server/ai";
const COSTS = "llm-costs.gen.json";
const ENTRY = "virtual:entry";

const NO_METRIC =
  "{ inc() {}, observe() {}, labels() { return { inc() {}, observe() {} }; } }";

const swapped =
  (...swaps: readonly (readonly [from: string, to: string])[]) =>
  (source: string) => {
    let text = source;
    for (const [from, to] of swaps) {
      if (!text.includes(from)) {
        throw new Error(`PostHog's source no longer has ${from}`);
      }
      text = text.replaceAll(from, () => to);
    }
    return text;
  };

const SEARCH_ONCE = `
const MAX_SEARCHES = 200;
let searches = new Map();
export const searchWithin = (request) => { searches = request; };
const searchOnce = (model, costs, provider, serviceTier) => {
  const exact = ownRow(costs, model.toLowerCase());
  if (exact) return exact;
  const key = JSON.stringify([model, provider, serviceTier]);
  if (!searches.has(key) && searches.size < MAX_SEARCHES) {
    searches.set(key, searchModelInCosts(model, costs, provider, serviceTier));
  }
  return searches.get(key);
};`;

const AI = "/ingestion/pipelines/ai";

const REPLACED: Readonly<Record<string, (source: string) => string>> = {
  [`${AI}/metrics.ts`]: (source) =>
    [...source.matchAll(/export const (?<name>\w+)/gu)]
      .map(({ groups }) => `export const ${groups?.["name"]} = ${NO_METRIC};`)
      .join("\n"),
  "/common/utils/logger.ts": () =>
    "export const logger = { debug() {}, info() {}, warn() {}, error() {} };",
  "/common/utils/json-parse.ts": () =>
    "export const parseJSON = (text) => JSON.parse(text);",
  [`${AI}/costs/cost-utils.ts`]: swapped(
    [String.raw`(\d+\.?\d*|\.\d+)`, String.raw`(\d+(?:\.\d*)?|\.\d+)`],
    ["Number.isFinite(value)", "Math.abs(value) < 1e21"],
    ["Number.isFinite(parsed)", "Math.abs(parsed) < 1e21"],
  ),
  [`${AI}/costs/index.ts`]: swapped([
    "if (!event.properties['$ai_total_cost_usd'])",
    "if (event.properties['$ai_total_cost_usd'] === undefined)",
  ]),
  [`${AI}/costs/cost-model-matching.ts`]: swapped(
    [
      "const manualMatch: ModelCostRow | undefined = findManualCost(model)",
      "if (model.length > 1000) return undefined;\nconst manualMatch = findManualCost(model)",
    ],
    ["= searchModelInCosts(", "= searchOnce("],
    [
      "const searchModelInCosts = (",
      `${SEARCH_ONCE}\nconst searchModelInCosts = (`,
    ],
  ),
  [`${AI}/otel/middleware/traceloop.ts`]: swapped(
    [
      "const consumedKeys: string[] = []",
      "const consumedKeys = []; const nestedByPlace = new Map()",
    ],
    [
      "let nestedEntry = entry.nested[group].find((e) => e.index === nestedIndex)",
      "const place = [index, group, nestedIndex].join('.'); let nestedEntry = nestedByPlace.get(place)",
    ],
    [
      "entry.nested[group].push(nestedEntry)",
      "entry.nested[group].push(nestedEntry); nestedByPlace.set(place, nestedEntry)",
    ],
  ),
  [`${AI}/tools/extract-tool-calls.ts`]: swapped([
    String.raw`ResponseFunctionToolCall\([^)]*name=`,
    String.raw`ResponseFunctionToolCall\((?:(?!ResponseFunctionToolCall\()[^)])*name=`,
  ]),
};

const ENTRY_SOURCE = `
import { processAiEvent } from "~/ingestion/pipelines/ai/process-ai-event";
import { searchWithin } from "~/ingestion/pipelines/ai/costs/cost-model-matching";
import { createValidateAiEventTokensStep } from "~/ingestion/pipelines/ai/steps/validate-ai-event-tokens";
const validate = createValidateAiEventTokensStep();
export const processEvent = (event, searches = new Map()) => {
  searchWithin(searches);
  validate({ event }).catch(() => {});
  return processAiEvent(event);
};
`;

const postHog = (sources: string): Plugin => ({
  name: "openhawk:posthog-ai",
  enforce: "pre",
  resolveId(id) {
    if (id.endsWith(ENTRY)) {
      return ENTRY;
    }
    return id.endsWith("llm-costs.json")
      ? { id: `./${COSTS}`, external: true }
      : undefined;
  },
  load(id) {
    return id === ENTRY ? ENTRY_SOURCE : undefined;
  },
  transform(source, id) {
    return id.startsWith(sources)
      ? REPLACED[id.slice(sources.length)]?.(source)
      : undefined;
  },
  renderChunk: (code) =>
    code.replace(`"./${COSTS}"`, `"./${COSTS}" with { type: "json" }`),
});

runScript(
  Effect.gen(function* aiEnrichment() {
    const [, , checkout] = process.argv;
    if (checkout === undefined) {
      return yield* new ScriptFailure({
        message: `Usage: node scripts/ai-enrichment.ts <checkout of github.com/PostHog/posthog-foss at ${COMMIT}>`,
      });
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sources = path.resolve(checkout, "nodejs/src");
    const bigDecimal = yield* path.fromFileUrl(
      new URL(import.meta.resolve("js-big-decimal")),
    );
    yield* Effect.promise(() =>
      build({
        configFile: false,
        publicDir: false,
        logLevel: "warn",
        resolve: {
          alias: {
            "~": sources,
            "js-big-decimal": bigDecimal,
          },
        },
        plugins: [postHog(sources)],
        build: {
          target: "es2024",
          minify: false,
          emptyOutDir: false,
          outDir: OUT,
          lib: {
            entry: ENTRY,
            formats: ["es"],
            fileName: () => "enrichment.bundle.js",
          },
          rolldownOptions: {
            output: {
              comments: false,
              banner: `// Generated by scripts/ai-enrichment.ts from github.com/PostHog/posthog-foss ${COMMIT} (MIT) and js-big-decimal (MIT). Do not edit.`,
            },
          },
        },
      }),
    );
    const costs: unknown = JSON.parse(
      yield* fs.readFileString(
        path.join(
          sources,
          "ingestion/pipelines/ai/costs/providers/llm-costs.json",
        ),
      ),
    );
    yield* fs.writeFileString(
      path.join(OUT, COSTS),
      `${JSON.stringify(costs)}\n`,
    );
    return yield* Effect.void;
  }),
);
