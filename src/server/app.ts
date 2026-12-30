import type { EveryAppUser } from "@every-app/sdk/server";
import { ConfigProvider, Context, Effect, Layer } from "effect";
import {
  FetchHttpClient,
  FindMyWay,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import type { Database as RequestDatabase } from "../db/database.ts";
import { projectsPath } from "./api/environments.ts";
import { Members } from "./api/members.ts";
import { ApiRoutes } from "./api/router.ts";
import { CurrentUser, Database } from "./http/request-services.ts";
import { ServerErrors } from "./http/server-errors.ts";
import { EventSink } from "./ingest/event-sink.ts";
import { IngestRoutes } from "./ingest/router.ts";
import { TokenCache } from "./ingest/token-authority.ts";
import { EventQuery } from "./storage/event-query.ts";
import { ReplayStore } from "./storage/replay-store.ts";
import { SymbolStore } from "./storage/symbol-store.ts";

const TRAILING_SLASHES = /(?<!\/)\/+$/u;

export const pathAsSent = (url: string): string => {
  const queryAt = url.indexOf("?");
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? "" : url.slice(queryAt);
  const trimmed = projectsPath(path.replace(TRAILING_SLASHES, "")) || "/";
  return `${trimmed.replaceAll("%", "%25")}${query}`;
};

const PathAsSent = HttpRouter.middleware(
  (effect) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Effect.provideService(
        effect,
        HttpServerRequest.HttpServerRequest,
        request.modify({ url: pathAsSent(request.url) }),
      ),
    ),
  { global: true },
);

const notFound = Effect.succeed(HttpServerResponse.empty({ status: 404 }));

const AppAnswerRoutes = HttpRouter.addAll([
  HttpRouter.route("*", "/static", notFound),
  HttpRouter.route("*", "*", notFound),
]);

export const AppRoutes = Layer.mergeAll(
  IngestRoutes,
  ApiRoutes,
  AppAnswerRoutes,
  ServerErrors.pipe(Layer.provide(PathAsSent)),
);

export const ROUTER_CONFIG: Partial<FindMyWay.RouterConfig> = {
  ...FindMyWay.strictConfig,
  maxParamLength: Number.MAX_SAFE_INTEGER,
};

export const APP_OPTIONS = {
  routerConfig: ROUTER_CONFIG,
  disableLogger: true,
} as const;

export const makeWebApp = () =>
  HttpRouter.toWebHandler(
    AppRoutes.pipe(HttpRouter.provideRequest(FetchHttpClient.layer)),
    APP_OPTIONS,
  );

export interface RequestResources {
  readonly sink: EventSink["Service"];
  readonly database: RequestDatabase;
  readonly tokens: TokenCache["Service"];
  readonly eventQuery: EventQuery["Service"];
  readonly replays: ReplayStore["Service"];
  readonly symbols: SymbolStore["Service"];
  readonly config: ConfigProvider.ConfigProvider;
  readonly user: EveryAppUser | null;
  readonly members: Members["Service"];
}

export const requestContext = (resources: RequestResources) =>
  Context.make(EventSink, resources.sink).pipe(
    Context.add(Database, resources.database),
    Context.add(TokenCache, resources.tokens),
    Context.add(EventQuery, resources.eventQuery),
    Context.add(ReplayStore, resources.replays),
    Context.add(SymbolStore, resources.symbols),
    Context.add(ConfigProvider.ConfigProvider, resources.config),
    Context.add(CurrentUser, resources.user),
    Context.add(Members, resources.members),
  );
