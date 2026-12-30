import { Data, Effect, Option, Stream } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpMethod,
} from "effect/http";

import { MAX_TOKEN_BYTES } from "../ingest/token-rule.ts";
import { capped } from "../lib/compression.ts";
import { BODY_LIMIT, withoutPersonalKeys } from "./private-body.ts";
import { IsProjectToken } from "./project-token.ts";

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

const MEMBER_HEADER = /^(?:cookie$|cf-access-|x-everyapp-)/u;

const BEARER = /^bearer \s*(?<token>\S+)$/iu;
const PROJECT_KEY = /^ph[cs]_/u;
const PERSONAL_KEY = "phx_";
const UNPREFIXED = /^(?!ph[a-z]_|epat_)[\w-]+$/u;
const CAPTURE_V1 = "/i/v1/";

const isWebSocketUpgrade = (request: Request) =>
  (request.headers.get("upgrade") ?? "")
    .split(",")
    .some((protocol) => protocol.trim().toLowerCase() === "websocket");

const forwardedFor = (headers: Headers) => {
  const visitor = headers.get("cf-connecting-ip");
  const existing = headers.get("x-forwarded-for");
  if (visitor === null) {
    return existing;
  }
  if (existing === null) {
    return visitor;
  }
  const lastHop = existing.split(",").at(-1)?.trim();
  return lastHop === visitor ? existing : `${existing}, ${visitor}`;
};

const outgoingHeaders = (request: Request) => {
  const headers = new Headers(request.headers);
  const namedInConnection = (request.headers.get("connection") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");
  const withheld = [...headers]
    .filter(
      ([name, value]) =>
        MEMBER_HEADER.test(name) || value.includes(PERSONAL_KEY),
    )
    .map(([name]) => name);
  for (const name of [
    ...HOP_BY_HOP,
    ...namedInConnection,
    ...withheld,
    "host",
    "content-length",
  ]) {
    headers.delete(name);
  }
  const forwarded = forwardedFor(headers);
  if (forwarded !== null) {
    headers.set("x-forwarded-for", forwarded);
  }
  return headers;
};

const publicSearch = (search: string) =>
  search
    .slice(1)
    .split("&")
    .filter((part) => {
      const parameter = new URLSearchParams(part);
      return (
        !parameter.has("personal_api_key") &&
        !parameter.toString().includes(PERSONAL_KEY)
      );
    })
    .join("&");

const destinationUrl = (request: Request, origin: string) => {
  const incoming = new URL(request.url);
  const target = new URL(origin);
  target.pathname = incoming.pathname;
  target.search = publicSearch(incoming.search);
  return target.href;
};

export class Unforwardable extends Data.TaggedError("Unforwardable")<{
  readonly reason: "BodyOnGetOrHead" | "UnknownMethod" | "WebSocketUpgrade";
}> {}

export class Unreachable extends Data.TaggedError("Unreachable")<{
  readonly reason: string;
}> {}

const hasProjectKey = (request: Request) =>
  Effect.gen(function* () {
    const authorization = request.headers.get("authorization") ?? "";
    const token = BEARER.exec(authorization)?.groups?.["token"] ?? "";
    if (PROJECT_KEY.test(token)) {
      return true;
    }
    return (
      UNPREFIXED.test(token) &&
      token.length <= MAX_TOKEN_BYTES &&
      new URL(request.url).pathname.startsWith(CAPTURE_V1) &&
      (yield* (yield* IsProjectToken)(token))
    );
  }).pipe(
    Effect.mapError(() => new Unreachable({ reason: "ProjectTokenNotRead" })),
  );

const NETWORK_FAILURES: readonly (readonly [RegExp, string])[] = [
  [/lookup address|name or service not known|\bdns\b/iu, "DnsFailed"],
  [/refused/iu, "ConnectionRefused"],
  [/reset/iu, "ConnectionReset"],
  [/connection lost/iu, "ConnectionLost"],
  [/\b(?:tls|ssl)\b|certificate/iu, "TlsFailed"],
  [/timed out|timeout/iu, "TimedOut"],
];

export const describeFailure = (cause: unknown) => {
  if (!(cause instanceof Error)) {
    return typeof cause;
  }
  if (cause.name === "TimeoutError") {
    return "TimedOut";
  }
  const known = NETWORK_FAILURES.find(([pattern]) =>
    pattern.test(cause.message),
  );
  return known === undefined ? cause.name : known[1];
};

const sizeOf = (chunk: unknown) =>
  chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk)
    ? chunk.byteLength
    : 1;

const readsAByte = (
  reader: ReadableStreamDefaultReader,
): Effect.Effect<boolean, Unreachable> =>
  Effect.tryPromise({
    try: (): Promise<ReadableStreamReadResult<unknown>> => reader.read(),
    catch: (cause) => new Unreachable({ reason: describeFailure(cause) }),
  }).pipe(
    Effect.flatMap((result) => {
      if (result.done) {
        return Effect.succeed(false);
      }
      return sizeOf(result.value) > 0
        ? Effect.succeed(true)
        : readsAByte(reader);
    }),
  );

const refuseAnyByte = (body: ReadableStream) =>
  Effect.acquireUseRelease(
    Effect.sync(() => body.getReader()),
    (reader) =>
      readsAByte(reader).pipe(
        Effect.flatMap((found) =>
          found
            ? Effect.sync(() => {
                reader.cancel().catch(() => null);
              }).pipe(
                Effect.andThen(
                  Effect.fail(new Unforwardable({ reason: "BodyOnGetOrHead" })),
                ),
              )
            : Effect.succeed(null),
        ),
      ),
    (reader) =>
      Effect.sync(() => {
        reader.releaseLock();
      }),
  );

export const bodyOf = (
  request: Request,
): Effect.Effect<
  ReadableStream<Uint8Array> | null,
  Unforwardable | Unreachable
> => {
  const { body } = request;
  return body === null ||
    (request.method !== "GET" && request.method !== "HEAD")
    ? Effect.succeed(body)
    : refuseAnyByte(body);
};

const readWhole = (body: ReadableStream<Uint8Array>) =>
  Stream.mkUint8Array(
    capped(BODY_LIMIT)(
      Stream.fromReadableStream({
        evaluate: () => body,
        onError: (cause) => new Unreachable({ reason: describeFailure(cause) }),
      }),
    ),
  );

const apartFromTheApp = (response: Response) => {
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  headers.delete("clear-site-data");
  headers.append("content-security-policy", "sandbox");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export const send = (
  request: Request,
  origin: string,
  body: ReadableStream<Uint8Array> | null,
) =>
  Effect.gen(function* sendOn() {
    const { method } = request;
    if (isWebSocketUpgrade(request)) {
      return yield* new Unforwardable({ reason: "WebSocketUpgrade" });
    }
    if (!HttpMethod.isHttpMethod(method)) {
      return yield* new Unforwardable({ reason: "UnknownMethod" });
    }
    const headers = outgoingHeaders(request);
    if (!(yield* hasProjectKey(request))) {
      headers.delete("authorization");
    }
    let outgoing = HttpClientRequest.make(method)(
      destinationUrl(request, origin),
    );
    if (body !== null) {
      const sent = yield* withoutPersonalKeys(yield* readWhole(body), headers);
      outgoing = HttpClientRequest.setBody(outgoing, HttpBody.raw(sent.bytes));
      if (sent.encoding !== undefined) {
        headers.set("content-encoding", sent.encoding);
      }
    }
    const response = yield* HttpClient.execute(
      HttpClientRequest.setHeaders(outgoing, headers),
    ).pipe(
      Effect.mapError(
        (error) => new Unreachable({ reason: describeFailure(error.cause) }),
      ),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
      }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    );
    return yield* Option.match(HttpClientResponse.toWeb(response), {
      onNone: () =>
        Effect.fail(new Unreachable({ reason: "ResponseNotFromFetch" })),
      onSome: (answer) => Effect.succeed(apartFromTheApp(answer)),
    });
  });
