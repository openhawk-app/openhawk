import { Config, Data, Effect, Option } from "effect";

import { isTestDatabase } from "../src/server/testing/test-database.ts";

const DEV = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const TEST = "TEST_DATABASE_URL";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

class MigrationTargetsError extends Data.TaggedError("MigrationTargetsError")<{
  readonly message: string;
}> {}

const identity = (url: URL): string =>
  [
    LOOPBACK.has(url.hostname) ? "localhost" : url.hostname,
    url.port === "" ? "5432" : url.port,
    decodeURIComponent(url.pathname.slice(1)),
  ].join("/");

export const sameDatabase = (one: string, other: string): boolean =>
  identity(new URL(one)) === identity(new URL(other));

const isPostgresDatabase = (value: string): boolean => {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return (
    (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
    url.pathname.length > 1
  );
};

export const migrationTargets = Effect.gen(function* migrationTargets() {
  const test = yield* Effect.mapError(
    Config.NonEmptyString(TEST),
    () =>
      new MigrationTargetsError({
        message: `Put ${TEST} in .env.local first.`,
      }),
  );
  const dev = yield* Config.option(Config.NonEmptyString(DEV));
  const named = [
    ...Option.toArray(dev).map((url) => [DEV, url] as const),
    [TEST, test] as const,
  ];
  const unreadable = named.flatMap(([name, value]) =>
    isPostgresDatabase(value) ? [] : [name],
  );
  if (unreadable.length > 0) {
    return yield* new MigrationTargetsError({
      message: `${unreadable.join(" and ")} in .env.local must be a postgres:// URL that names a database.`,
    });
  }
  if (!isTestDatabase(new URL(test))) {
    return yield* new MigrationTargetsError({
      message: "TEST_DATABASE_URL's database or host name must be marked test.",
    });
  }
  if (Option.isSome(dev) && sameDatabase(dev.value, test)) {
    return yield* new MigrationTargetsError({
      message:
        "TEST_DATABASE_URL names the dev database. Give the tests a database of their own.",
    });
  }
  return named.map(([, url]) => url);
});
