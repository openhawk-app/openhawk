import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseEnv } from "node:util";

import { defineEveryApp } from "@every-app/sdk";

import {
  LAKE_NAMESPACE,
  LAKE_TABLE,
  STREAM_FIELDS,
} from "./config-values.gen.ts";

const SECRETS = new URL(".everyapp/secrets.env", import.meta.url);
const secrets = existsSync(SECRETS)
  ? parseEnv(readFileSync(SECRETS, "utf8"))
  : {};
const setting = (name: string) => secrets[name]?.trim() ?? "";

const databaseOf = (name: string) => {
  const url = setting(name);
  if (url === "") {
    return [];
  }
  if (!URL.canParse(url)) {
    throw new Error(`${name} in .everyapp/secrets.env isn't a database URL.`);
  }
  const { hostname, pathname } = new URL(url);
  return [`${hostname}${pathname}`];
};

const databases = new Set(
  ["POSTGRES_DATABASE_URL", "HYPERDRIVE_ORIGIN_URL"].flatMap((name) =>
    databaseOf(name),
  ),
);
if (databases.size > 1) {
  throw new Error(
    "POSTGRES_DATABASE_URL and HYPERDRIVE_ORIGIN_URL in .everyapp/secrets.env name different databases. OpenHawk would migrate one and use the other.",
  );
}
const DATABASE = databases.size === 0 ? "d1" : "postgres";

const ingestMethods = ["GET", "POST", "OPTIONS"];
const ingestWithAndWithoutTrailingSlash = (path: string) => [
  { path, methods: ingestMethods },
  { path: `${path}/`, methods: ingestMethods },
];
const apiMethods = ["GET", "HEAD", "OPTIONS", "POST", "PATCH", "PUT", "DELETE"];
const asset = (path: string) => ({ path, methods: ["GET", "OPTIONS"] });
const flagsMethods = ["GET", "HEAD", "POST", "OPTIONS"];
const flagsWithAndWithoutTrailingSlash = (path: string) => [
  { path, methods: flagsMethods },
  { path: `${path}/`, methods: flagsMethods },
];

const app = {
  id: "openhawk",
  name: "OpenHawk",
  description:
    "Product analytics, session replay and error tracking, compatible with the PostHog SDKs.",
  dev: "node --env-file-if-exists=.env.local dev/serve.ts",
  public: [
    ...ingestWithAndWithoutTrailingSlash("/e"),
    { path: "/i/**", methods: ingestMethods },
    ...ingestWithAndWithoutTrailingSlash("/batch"),
    ...ingestWithAndWithoutTrailingSlash("/s"),
    ...ingestWithAndWithoutTrailingSlash("/capture"),
    ...ingestWithAndWithoutTrailingSlash("/track"),
    ...ingestWithAndWithoutTrailingSlash("/engage"),
    ...flagsWithAndWithoutTrailingSlash("/flags"),
    ...flagsWithAndWithoutTrailingSlash("/decide"),
    asset("/flags/definitions"),
    asset("/array/*/config*"),
    asset("/static/**"),
    { path: "/api/**", methods: apiMethods },
  ],
  features: {
    "forward-to-posthog": {
      name: "Forward to PostHog",
      why: "Sends each PostHog SDK request on to PostHog first and answers with PostHog's response, so PostHog keeps getting everything while you migrate.",
      settings: [
        {
          name: "FORWARD_TO",
          type: "url",
          how: "Your PostHog host with no path, such as https://us.i.posthog.com or https://eu.i.posthog.com.",
        },
      ],
    },
    "pause-erasing": {
      name: "Pause erasing",
      why: "Stops erasing deleted events from storage, and stops removing old versions of the event files. Deleted events stay hidden.",
      settings: [
        {
          name: "PAUSE_ERASING",
          type: "boolean",
          how: "true to pause, false or unset to erase.",
        },
      ],
    },
  },
  capabilities: {
    members: {
      access: "read",
      why: "A personal API key works only while the member who made it is still in the organization.",
    },
  },
} as const;

const resources = {
  pipelines: [
    {
      name: "EVENTS",
      bucket: "LAKE",
      namespace: LAKE_NAMESPACE,
      table: LAKE_TABLE,
      schema: STREAM_FIELDS,
      rolling: { intervalSeconds: 60 },
    },
  ],
  r2: ["REPLAYS", "SYMBOLS", { name: "LAKE", catalog: {}, sql: true }],
} as const;

export const manifests = {
  d1: defineEveryApp({
    ...app,
    database: { provider: "d1" },
    resources: {
      ...resources,
      d1: ["DB"],
      durableObjects: [{ name: "BASIN_FOLD", className: "BasinFoldOnD1" }],
    },
    migrations: {
      engine: "drizzle",
      dialect: "sqlite",
      dir: "drizzle/sqlite",
      config: "drizzle.sqlite.config.ts",
    },
  }),
  postgres: defineEveryApp({
    ...app,
    database: { provider: "postgres", region: "aws:us-east-1" },
    resources: {
      ...resources,
      durableObjects: [{ name: "BASIN_FOLD", className: "BasinFold" }],
      hyperdrive: [
        { name: "HYPERDRIVE", caching: "off", originConnectionLimit: 12 },
      ],
    },
    migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle/pg" },
  }),
};

const [, program = "", ...args] = process.argv;
if (
  basename(program) === "release-pack.ts" ||
  (basename(program).startsWith("everyapp") && args.includes("release"))
) {
  for (const name of ["POSTGRES_DATABASE_URL", "HYPERDRIVE_ORIGIN_URL"]) {
    if (setting(name)) {
      process.stderr.write(
        `Nothing was packed. .everyapp/secrets.env has ${name}, which is only for this install. Pack a release from a clone without that file.\n`,
      );
      process.exit(1);
    }
  }
}

export default manifests[DATABASE];
