import type { EveryAppUser } from "@every-app/sdk/server";
import { Context, DateTime, Effect, Fiber } from "effect";
import { constVoid } from "effect/Function";

import type { Database as RequestDatabase } from "../../db/database.ts";

export class Database extends Context.Service<Database, RequestDatabase>()(
  "openhawk/Database",
) {}

export class CurrentUser extends Context.Service<
  CurrentUser,
  EveryAppUser | null
>()("openhawk/CurrentUser") {}

export const ArrivalTime = Context.Reference<Effect.Effect<Date>>(
  "openhawk/ArrivalTime",
  { defaultValue: () => DateTime.nowAsDate },
);

export const KeepAlive = Context.Reference<(work: Promise<unknown>) => void>(
  "openhawk/KeepAlive",
  { defaultValue: () => constVoid },
);

export const keptAlive = <Success, Failure, Requirements>(
  work: Effect.Effect<Success, Failure, Requirements>,
) =>
  Effect.withFiber<Success, Failure, Requirements>((fiber) =>
    Effect.flatMap(KeepAlive, (keepAlive) => {
      keepAlive(Effect.runPromise(Fiber.await(fiber)));
      return work;
    }),
  );
