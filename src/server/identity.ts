import type { EveryAppUser } from "@every-app/sdk/server";
import type { Effect } from "effect";
import type { HttpClient } from "effect/http";

import type { Members } from "./api/members.ts";

type SignedInHandler = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  user: EveryAppUser | null,
) => Response | Promise<Response>;

export interface Identity {
  readonly serve: (
    handler: SignedInHandler,
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ) => Effect.Effect<Response, never, HttpClient.HttpClient>;
  readonly members: (
    env: Env,
    request: Request,
    user: EveryAppUser | null,
  ) => Members["Service"];
}
