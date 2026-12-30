import { Effect } from "effect";

import { migrationTargets } from "./migration-targets.ts";
import { ScriptFailure, runCommand, runScript } from "./script-main.ts";

runScript(
  Effect.gen(function* migrate() {
    const targets = yield* Effect.mapError(
      migrationTargets,
      (error) => new ScriptFailure({ message: error.message }),
    );
    for (const url of targets) {
      yield* runCommand("pnpm", ["exec", "drizzle-kit", "migrate"], {
        POSTGRES_DATABASE_URL: url,
      });
    }
  }),
);
