import { Console, Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// oxlint-disable-next-line import/no-unassigned-import
import "../everyapp.config.ts";
import {
  compareWithReleases,
  currentMigrations,
  migrationFiles,
  releasedMigrations,
  unsafeMigrations,
} from "./released-migrations.ts";
import { ScriptFailure, runCommand, runScript } from "./script-main.ts";

const changes = Effect.fn("changes")(function* changes(cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.string(
    ChildProcess.make("git", ["status", "--porcelain"], { cwd }),
  );
});

runScript(
  Effect.scoped(
    Effect.gen(function* releasePack() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(import.meta.dirname, "..");
      const tarball = path.join(root, "everyapp-release.tar.gz");
      if ((yield* changes(root)) !== "") {
        return yield* new ScriptFailure({
          message: "Commit your changes first: a release is packed from HEAD.",
        });
      }

      const current = yield* currentMigrations;
      const releases = yield* releasedMigrations;
      const { changed, tooEarly, unreleased } = compareWithReleases(
        releases,
        current,
      );
      if (changed.length > 0) {
        return yield* new ScriptFailure({
          message: `Installs already ran ${changed.join(", ")}. Undo the edit and add a new migration.`,
        });
      }
      if (tooEarly.length > 0) {
        return yield* new ScriptFailure({
          message: `${tooEarly.join(", ")} is dated before a released migration, so some installs can't update. Delete it and run \`pnpm db:generate\` again.`,
        });
      }
      const unsafe = unsafeMigrations(releases, yield* migrationFiles);
      if (unsafe.length > 0) {
        return yield* new ScriptFailure({
          message: `These could break the version that is still running during an update. See docs/development/README.md.\n${unsafe.join("\n")}`,
        });
      }
      if (unreleased.length > 0) {
        const added = Object.fromEntries(
          unreleased.map((name) => [name, current[name]]),
        );
        return yield* new ScriptFailure({
          message: `Add the new migrations to drizzle/releases/migrations.json under this release, and commit:\n${JSON.stringify(added, null, 2)}`,
        });
      }

      const temporary = yield* fs.makeTempDirectoryScoped({
        prefix: "openhawk-release-",
      });
      const copy = path.join(temporary, "openhawk");
      yield* runCommand("git", ["clone", "--quiet", root, copy], {});
      yield* runCommand("pnpm", ["install", "--frozen-lockfile"], {}, copy);

      yield* runCommand("pnpm", ["db:generate"], {}, copy);
      if ((yield* changes(copy)) !== "") {
        return yield* new ScriptFailure({
          message:
            "The schema has changes no migration covers. Run `pnpm db:generate` and commit the result.",
        });
      }

      yield* runCommand(
        "pnpm",
        ["exec", "everyapp", "release", "--out", tarball],
        {},
        copy,
      );
      return yield* Console.log(`Packed ${tarball}`);
    }),
  ),
);
