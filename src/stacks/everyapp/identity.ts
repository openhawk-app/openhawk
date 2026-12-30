import { everyApp } from "@every-app/sdk/server";
import { Effect } from "effect";

import type { Identity } from "../../server/identity.ts";
import { makeTools } from "../../server/tools/index.ts";
import type { EventQueryFor } from "../cloudflare/worker-env.ts";
import { membersFor, toolResources } from "../cloudflare/worker-env.ts";

export const everyAppIdentity = (eventQuery: EventQueryFor): Identity => {
  const tools = makeTools(
    toolResources((env) => membersFor(env, { background: true }), eventQuery),
  );
  return {
    serve: (handler, request, env, ctx) =>
      Effect.promise(() =>
        everyApp<Env>(handler, { tools }).fetch(request, env, ctx),
      ),
    members: (env, request, user) =>
      membersFor(env, user === null ? { background: true } : request),
  };
};
