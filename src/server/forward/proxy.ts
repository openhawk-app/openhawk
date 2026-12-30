import {
  ConfigProvider,
  Data,
  DateTime,
  Deferred,
  Duration,
  Effect,
} from "effect";
import type { HttpClient } from "effect/http";

import { servedByApi } from "../api-paths.ts";
import { MAX_BODY_BYTES } from "../ingest/decode-body.ts";
import {
  AI_V1_PATHS,
  CAPTURE_PATHS,
  CAPTURE_V1_PATHS,
} from "../ingest/sdk-paths.ts";
import type { BodyTooLarge } from "./private-body.ts";
import { calledBySdks } from "./sdk-api-paths.ts";
import { bodyOf, describeFailure, send } from "./send.ts";
import type { Unforwardable, Unreachable } from "./send.ts";
import { forwarding } from "./settings.ts";
import { splitBody } from "./split-body.ts";
import type { SplitBody } from "./split-body.ts";

export const COPY_LAG_LIMIT_BYTES = MAX_BODY_BYTES;

export const COPY_AFTER_PRIMARY = Duration.subtract(
  Duration.seconds(30),
  Duration.seconds(2),
);

export const COPY_WAITS_FOR_PRIMARY = Duration.seconds(6);

export interface CopyLimits {
  readonly lagBytes: number;
  readonly waitForPrimary: Duration.Input;
  readonly afterPrimary: Duration.Input;
}

export type OpenHawk = (
  request: Request,
  arrival: Effect.Effect<Date>,
) => Promise<Response>;

const CLIENT_ERROR = 400;
const SERVER_ERROR = 500;
const BAD_GATEWAY = 502;
const CONTENT_TOO_LARGE = 413;

const CAPTURE: ReadonlySet<string> = new Set([
  ...CAPTURE_PATHS,
  ...CAPTURE_V1_PATHS,
  ...AI_V1_PATHS,
]);

type Route = "Forward" | "PassThrough" | "OpenHawk";

const routeOf = (request: Request): Route => {
  const { pathname } = new URL(request.url);
  if (pathname.split("/")[1] === "api") {
    return calledBySdks(pathname) ? "PassThrough" : "OpenHawk";
  }
  if (!servedByApi(pathname)) {
    return "OpenHawk";
  }
  return (request.method === "POST" || request.method === "GET") &&
    CAPTURE.has(pathname.replace(/(?<!\/)\/+$/u, ""))
    ? "Forward"
    : "PassThrough";
};

class CopyCut extends Data.TaggedError("CopyCut")<{
  readonly reason: "CopyTimedOut" | "PrimaryStillReading";
}> {}

class CaptureFailed extends Data.TaggedError("CaptureFailed")<{
  readonly reason: string;
}> {}

const deadlineFor = (
  body: SplitBody,
  primarySettled: Deferred.Deferred<void>,
  afterPrimary: Duration.Input,
) =>
  Effect.raceFirst(Deferred.await(primarySettled), body.ended).pipe(
    Effect.andThen(Effect.sleep(afterPrimary)),
    Effect.andThen(body.primaryStillReading),
    Effect.flatMap((primaryStillReading) =>
      Effect.fail(
        new CopyCut({
          reason: primaryStillReading ? "PrimaryStillReading" : "CopyTimedOut",
        }),
      ),
    ),
  );

const statusOf = (response: Response) =>
  Effect.tryPromise(() => response.body?.cancel() ?? Promise.resolve()).pipe(
    Effect.ignore,
    Effect.as(response.status),
  );

const notStored = (fields: Readonly<Record<string, unknown>>) =>
  Effect.logWarning("forwarded capture not stored").pipe(
    Effect.annotateLogs(fields),
  );

const copyRequest = (
  request: Request,
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
) => {
  const init = { body, signal, duplex: "half" };
  return new Request(request, init);
};

const captureCopy = (
  request: Request,
  body: SplitBody,
  primarySettled: Deferred.Deferred<void>,
  capture: (copy: Request) => Promise<Response>,
  { waitForPrimary, afterPrimary }: CopyLimits,
) =>
  Deferred.await(primarySettled).pipe(
    Effect.raceFirst(Effect.andThen(body.ended, Effect.sleep(waitForPrimary))),
    Effect.andThen(
      Effect.tryPromise({
        try: (signal) => capture(copyRequest(request, body.copy, signal)),
        catch: (cause) => new CaptureFailed({ reason: describeFailure(cause) }),
      }),
    ),
    Effect.flatMap(statusOf),
    Effect.raceFirst(body.dropped),
    Effect.raceFirst(deadlineFor(body, primarySettled, afterPrimary)),
    Effect.flatMap((status) =>
      status >= CLIENT_ERROR ? notStored({ status }) : Effect.void,
    ),
    Effect.catchTags({
      CaptureFailed: ({ reason }) => notStored({ error: reason }),
      CopyCut: ({ reason }) => notStored({ error: reason }),
      CopyDropped: ({ reason }) => notStored({ error: reason }),
    }),
    Effect.ensuring(body.cut),
  );

const uncached = (response: Response) => {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const forward = (
  request: Request,
  context: Pick<ExecutionContext, "waitUntil">,
  origin: string,
  openhawk: OpenHawk,
  limits: CopyLimits,
) =>
  Effect.gen(function* forwardThenCapture() {
    const arrivedAt = yield* DateTime.nowAsDate;
    const body = yield* splitBody(request.body, limits.lagBytes);
    const primarySettled = yield* Deferred.make<void>();
    const runInBackground = Effect.runPromiseWith(yield* Effect.context());
    context.waitUntil(
      runInBackground(
        captureCopy(
          request,
          body,
          primarySettled,
          (copy) => openhawk(copy, Effect.succeed(arrivedAt)),
          limits,
        ),
      ),
    );
    return yield* send(request, origin, body.primary).pipe(
      Effect.tap(() => body.primaryAnswered),
      Effect.map((answer) =>
        request.method === "GET" ? uncached(answer) : answer,
      ),
      Effect.onError(() => body.primaryStopped),
      Effect.ensuring(Deferred.complete(primarySettled, Effect.void)),
    );
  });

const badGateway = (message: string, error: string) =>
  Effect.logError(message).pipe(
    Effect.annotateLogs({ error }),
    Effect.as(new Response(null, { status: BAD_GATEWAY })),
  );

const answeringFailures = <Services>(
  answer: Effect.Effect<
    Response,
    BodyTooLarge | Unforwardable | Unreachable,
    Services
  >,
) =>
  answer.pipe(
    Effect.catchTags({
      BodyTooLarge: () =>
        Effect.succeed(new Response(null, { status: CONTENT_TOO_LARGE })),
      Unforwardable: ({ reason }) => badGateway("forward refused", reason),
      Unreachable: ({ reason }) => badGateway("forward failed", reason),
    }),
  );

const passThrough = (request: Request, origin: string) =>
  answeringFailures(
    bodyOf(request).pipe(Effect.flatMap((body) => send(request, origin, body))),
  );

const served = (request: Request, openhawk: OpenHawk) =>
  Effect.promise(() => openhawk(request, DateTime.nowAsDate));

export const forwardOrServe = (
  request: Request,
  env: unknown,
  context: Pick<ExecutionContext, "waitUntil">,
  openhawk: OpenHawk,
  limits: CopyLimits,
): Effect.Effect<Response, never, HttpClient.HttpClient> =>
  Effect.gen(function* routeRequest() {
    const setting = yield* forwarding;
    if (setting.state === "Off") {
      return yield* served(request, openhawk);
    }
    const route = routeOf(request);
    if (route === "Forward") {
      return yield* answeringFailures(
        forward(request, context, setting.origin, openhawk, limits),
      ).pipe(Effect.annotateLogs({ path: new URL(request.url).pathname }));
    }
    return route === "PassThrough"
      ? yield* passThrough(request, setting.origin)
      : yield* served(request, openhawk);
  }).pipe(
    Effect.catchTag("InvalidForwarding", ({ message }) =>
      Effect.logError(message).pipe(
        Effect.as(new Response(message, { status: SERVER_ERROR })),
      ),
    ),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(env),
    ),
  );
