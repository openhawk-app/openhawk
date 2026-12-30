import type { EveryAppUser } from "@every-app/sdk/server";
import pages from "@tanstack/react-start/server-entry";
import {
  ConfigProvider,
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Result,
} from "effect";
import type { Scope } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";

import { databaseLayer } from "./db/database.ts";
import { servedByApi } from "./server/api-paths.ts";
import type { Members } from "./server/api/members.ts";
import { makeWebApp, requestContext } from "./server/app.ts";
import {
  IsProjectToken,
  projectTokensIn,
} from "./server/forward/project-token.ts";
import {
  COPY_AFTER_PRIMARY,
  COPY_LAG_LIMIT_BYTES,
  COPY_WAITS_FOR_PRIMARY,
  forwardOrServe,
} from "./server/forward/proxy.ts";
import { SqlParserWasm, SqlTracing } from "./server/hawkql/config.ts";
import { askedByPerson } from "./server/http/asked-by-person.ts";
import { ArrivalTime, KeepAlive } from "./server/http/request-services.ts";
import { logServerError, serverErrorOf } from "./server/http/server-errors.ts";
import type { Identity } from "./server/identity.ts";
import { unavailableEventSink } from "./server/ingest/event-sink.ts";
import { WebCryptoLayer } from "./server/lib/crypto.ts";
import { pagesApi } from "./server/pages-api.ts";
import { setupRequired } from "./server/publication.ts";
import { withScriptPolicy } from "./server/script-policy.ts";
import { EventQuery } from "./server/storage/event-query.ts";
import { EventStream } from "./server/storage/event-stream.ts";
import {
  FoldRunner,
  WakeFold,
  wakeOrWarn,
} from "./server/storage/fold-runner.ts";
import { pipelineEventSink } from "./server/storage/pipeline-sink.ts";
import { ReplayStore } from "./server/storage/replay-store.ts";
import { SymbolStore } from "./server/storage/symbol-store.ts";
import { makeSymbolCaches } from "./server/storage/symbolicator.ts";
import { basinFold } from "./stacks/cloudflare/basin-fold.ts";
import { cloudflareEventQuery } from "./stacks/cloudflare/event-query.ts";
import { cronTrigger } from "./stacks/cloudflare/jobs.ts";
import { cloudflareLake, configuredLake } from "./stacks/cloudflare/lake.ts";
import type { Lake } from "./stacks/cloudflare/lake.ts";
import { requestServices } from "./stacks/cloudflare/services.ts";
import type { EventQueryFor } from "./stacks/cloudflare/worker-env.ts";
import {
  isolateTokens,
  PARSER_WASM,
  SQL_TRACER,
} from "./stacks/cloudflare/worker-env.ts";
import { everyAppIdentity } from "./stacks/everyapp/identity.ts";

const withHttp = <Value, Failure, Requirements>(
  action: Effect.Effect<Value, Failure, HttpClient.HttpClient | Requirements>,
) =>
  Effect.scoped(
    Effect.flatMap(Layer.build(FetchHttpClient.layer), (services) =>
      Effect.provideContext(action, services),
    ),
  );

const app = makeWebApp();

const symbolCaches = makeSymbolCaches();
const tokens = isolateTokens;

type Platform = Context.Context<
  EventQuery | EventStream | FoldRunner | ReplayStore | SymbolStore
>;

interface SignedIn {
  readonly platform: Platform;
  readonly members: Members["Service"];
}

export interface Stack {
  readonly platform: (
    env: Env,
  ) => Effect.Effect<Option.Option<Platform>, never, Scope.Scope>;
  readonly scheduled: (
    controller: ScheduledController,
    env: Env,
  ) => Promise<void>;
}

const servicesFor = (
  env: Env,
  ctx: ExecutionContext,
  user: EveryAppUser | null,
  { platform, members }: SignedIn,
) => {
  const database = databaseLayer(env);
  const replays = Context.get(platform, ReplayStore);
  const symbols = Context.get(platform, SymbolStore);
  const keepAlive = (work: Promise<unknown>) => {
    ctx.waitUntil(work);
  };
  return requestContext({
    sink: Result.match(database, {
      onFailure: () => unavailableEventSink,
      onSuccess: (pg) =>
        pipelineEventSink(
          { database: pg, tokens },
          Context.get(platform, EventStream),
          replays,
          { store: symbols, caches: symbolCaches, keepAlive },
          { keepAlive },
        ),
    }),
    database,
    tokens,
    eventQuery: Context.get(platform, EventQuery),
    replays,
    symbols,
    config: ConfigProvider.fromUnknown(env),
    user,
    members,
  }).pipe(
    Context.add(SqlParserWasm, PARSER_WASM),
    Context.add(SqlTracing, SQL_TRACER),
    Context.add(KeepAlive, keepAlive),
    Context.add(
      WakeFold,
      Effect.sync(() => {
        ctx.waitUntil(
          Effect.runPromise(wakeOrWarn(Context.get(platform, FoldRunner))),
        );
      }),
    ),
  );
};

const signedIn =
  (platform: Platform, identity: Identity, arrival: Effect.Effect<Date>) =>
  (
    request: Request,
    env: Env,
    ctx: ExecutionContext,
    visitor: EveryAppUser | null,
  ): Response | Promise<Response> => {
    const user = askedByPerson(request) ? visitor : null;
    const services = servicesFor(env, ctx, user, {
      platform,
      members: identity.members(env, request, user),
    }).pipe(Context.add(ArrivalTime, arrival));
    if (servedByApi(new URL(request.url).pathname)) {
      return app.handler(request, services);
    }
    if (user !== visitor) {
      return new Response(null, { status: 401 });
    }
    const page = withScriptPolicy((nonce) =>
      Promise.resolve(
        pages.fetch(request, {
          context: {
            api: pagesApi(request, (call) => app.handler(call, services)),
            user,
            nonce,
          },
        }),
      ),
    );
    return Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(Layer.build(WebCryptoLayer), (crypto) =>
          Effect.provideContext(page, crypto),
        ),
      ),
    );
  };

export const stackWorker = (
  { platform, scheduled }: Stack,
  identity: Identity,
): ExportedHandler<Env> => ({
  fetch(request, env, ctx) {
    const openhawk = (served: Request, arrival: Effect.Effect<Date>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const services = yield* platform(env);
          if (Option.isNone(services)) {
            return setupRequired();
          }
          return yield* identity.serve(
            signedIn(services.value, identity, arrival),
            served,
            env,
            ctx,
          );
        }).pipe(withHttp),
      );
    return Effect.runPromise(
      forwardOrServe(request, env, ctx, openhawk, {
        lagBytes: COPY_LAG_LIMIT_BYTES,
        waitForPrimary: COPY_WAITS_FOR_PRIMARY,
        afterPrimary: COPY_AFTER_PRIMARY,
      }).pipe(
        Effect.provideService(
          IsProjectToken,
          projectTokensIn(databaseLayer(env), tokens),
        ),
        withHttp,
        Effect.tapCause((cause) =>
          logServerError(
            serverErrorOf({
              method: request.method,
              route: "unrouted",
              status: 500,
              cause,
            }),
          ),
        ),
      ),
    );
  },
  scheduled,
});

export const openhawkWorker = (
  lake: Layer.Layer<Lake>,
  identity: Identity,
  eventQuery: EventQueryFor,
) => {
  const runtime = ManagedRuntime.make(lake);
  const entry = stackWorker(
    {
      platform: (env) =>
        Effect.gen(function* () {
          if (Option.isNone(yield* configuredLake(env))) {
            return Option.none();
          }
          const services = yield* Layer.build(requestServices(env));
          return Option.some(
            Context.add(services, EventQuery, eventQuery(env)),
          );
        }).pipe((work) =>
          Effect.flatMap(runtime.contextEffect, (services) =>
            Effect.provideContext(work, services),
          ),
        ),
      scheduled: (controller, env) =>
        runtime.runPromise(
          cronTrigger(controller, env).pipe(
            Effect.provideService(EventQuery, eventQuery(env)),
          ),
        ),
    },
    identity,
  );
  return { entry, BasinFold: basinFold(runtime) };
};

const worker = openhawkWorker(
  cloudflareLake,
  everyAppIdentity(cloudflareEventQuery),
  cloudflareEventQuery,
);
export default worker.entry;
export const { BasinFold } = worker;
export { BasinFold as BasinFoldOnD1 };
