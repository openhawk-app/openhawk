import { createHash } from "node:crypto";

import { Effect, FileSystem, Path, Schema } from "effect";

const Releases = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.String),
);

type Migrations = Readonly<Record<string, string>>;

const drizzle = Effect.map(Path.Path, (path) =>
  path.join(import.meta.dirname, "../drizzle"),
);

export const releasedMigrations = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(yield* drizzle, "releases/migrations.json");
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Releases))(
    yield* fs.readFileString(file),
  );
});

export const migrationFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: Record<string, string> = {};
  for (const dialect of ["pg", "sqlite"]) {
    const folder = path.join(yield* drizzle, dialect);
    for (const name of (yield* fs.readDirectory(folder)).toSorted()) {
      found[`${dialect}/${name}`] = yield* fs.readFileString(
        path.join(folder, name, "migration.sql"),
      );
    }
  }
  return found;
});

export const currentMigrations = Effect.map(migrationFiles, (files) =>
  Object.fromEntries(
    Object.entries(files).map(([name, sql]) => [
      name,
      createHash("sha256").update(sql).digest("hex"),
    ]),
  ),
);

const SAFE = [
  /^CREATE (?:TABLE|INDEX) /iu,
  /^ALTER TABLE \S+ ALTER COLUMN \S+ (?:DROP NOT NULL|SET DEFAULT (?!NULL\b).+)$/iu,
  /^(?:INSERT|PRAGMA|SELECT|UPDATE) /iu,
];
const CREATED = /^CREATE TABLE (?:IF NOT EXISTS )?(?<table>[^\s(]+)/iu;
const CHANGED =
  /^(?:ALTER TABLE|CREATE UNIQUE INDEX \S+ ON) (?<table>[^\s(]+)/iu;
const ADDED_COLUMN =
  /^ALTER TABLE \S+ ADD (?!(?:CHECK|CONSTRAINT|FOREIGN|PRIMARY|UNIQUE)\b)/iu;
const REQUIRED = /\bNOT NULL\b/iu;
const FILLED_IN = / (?:DEFAULT (?!NULL\b)|GENERATED )/iu;
const SECOND_CHANGE = /, ?(?:ADD|ALTER|DROP|RENAME) /iu;
const SAFE_SINCE = /^--\s*everyapp:contract\s+(?<release>\S+)\s*$/mu;

const addsOptionalColumn = (statement: string) =>
  ADDED_COLUMN.test(statement) &&
  !SECOND_CHANGE.test(statement) &&
  (!REQUIRED.test(statement) || FILLED_IN.test(statement));

export const unsafeChanges = (sql: string, earlier: readonly string[]) => {
  const release = SAFE_SINCE.exec(sql)?.groups?.["release"];
  if (release !== undefined && earlier.includes(release)) {
    return [];
  }
  const statements = sql
    .replaceAll("--> statement-breakpoint", ";\n")
    .replaceAll(/--.*$/gmu, "")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/gu, " ").trim())
    .filter((statement) => statement !== "");
  const created = new Set(
    statements.map((statement) => CREATED.exec(statement)?.groups?.["table"]),
  );
  return statements.filter((statement) => {
    const table = CHANGED.exec(statement)?.groups?.["table"];
    return !(
      SAFE.some((safe) => safe.test(statement)) ||
      addsOptionalColumn(statement) ||
      (table !== undefined && created.has(table))
    );
  });
};

const inVersionOrder = (releases: Readonly<Record<string, Migrations>>) =>
  Object.entries(releases).toSorted(([one], [other]) =>
    one.localeCompare(other, "en", { numeric: true }),
  );

export const unsafeMigrations = (
  releases: Readonly<Record<string, Migrations>>,
  files: Migrations,
) => {
  const ordered = inVersionOrder(releases);
  const versions = ordered.map(([version]) => version);
  return Object.entries(files).flatMap(([name, sql]) => {
    const index = ordered.findIndex(([, migrations]) => name in migrations);
    const earlier = index === -1 ? versions : versions.slice(0, index);
    return earlier.length === 0
      ? []
      : unsafeChanges(sql, earlier).map((change) => `${name}: ${change}`);
  });
};

const dialectOf = (migration: string) => migration.split("/")[0];

export const compareWithReleases = (
  releases: Readonly<Record<string, Migrations>>,
  current: Migrations,
) => {
  const released = Object.values(releases).flatMap((each) =>
    Object.entries(each),
  );
  const names = new Set(released.map(([name]) => name));
  const unreleased = Object.keys(current).filter((name) => !names.has(name));
  const inOrder = [
    ...inVersionOrder(releases).map(([, each]) => Object.keys(each)),
    unreleased,
  ];
  return {
    changed: released
      .filter(([name, hash]) => current[name] !== hash)
      .map(([name]) => name),
    tooEarly: inOrder.flatMap((migrations, index) =>
      migrations.filter((name) =>
        inOrder
          .slice(0, index)
          .flat()
          .some(
            (other) => dialectOf(other) === dialectOf(name) && other > name,
          ),
      ),
    ),
    unreleased,
  };
};
