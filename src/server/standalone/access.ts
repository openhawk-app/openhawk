import { Clock, Effect, Option, Result, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";

import { safeFailure } from "../http/server-errors.ts";
import type { AccessSettings } from "./settings.ts";

const KEYS_REFRESH_MILLIS = 60_000;
const KEYS_MAX_AGE_MILLIS = 3_600_000;
const CLOCK_SKEW_SECONDS = 60;
const SESSION_COOKIE = "CF_Authorization";

const Jwk = Schema.StructWithRest(
  Schema.Struct({ kid: Schema.String, kty: Schema.Literal("RSA") }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const Jwks = Schema.Struct({ keys: Schema.Array(Jwk) });
const Header = Schema.Struct({
  alg: Schema.Literal("RS256"),
  kid: Schema.String,
});
const Claims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  exp: Schema.Finite,
  nbf: Schema.optional(Schema.Finite),
  email: Schema.String,
});

interface KeySet {
  readonly fetchedAt: number;
  readonly keys: ReadonlyMap<string, CryptoKey>;
}

const keySets = new Map<string, KeySet>();

const importKey = (jwk: typeof Jwk.Type) =>
  Effect.tryPromise(() =>
    crypto.subtle.importKey(
      "jwk",
      { ...jwk, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    ),
  ).pipe(Effect.map((key) => [jwk.kid, key] as const));

const logRefusal = (status: number | null) =>
  Effect.tapError((error: unknown) =>
    Effect.logError(
      "Cloudflare Access's signing keys couldn't be loaded, so this sign-in is refused",
      { status, ...safeFailure(error) },
    ),
  );

const readKeys = Effect.fn("readAccessKeys")(function* readKeys(
  teamDomain: string,
  response: HttpClientResponse.HttpClientResponse,
) {
  const { keys } = yield* HttpClientResponse.schemaBodyJson(Jwks)(
    yield* HttpClientResponse.filterStatusOk(response),
  );
  const imported = new Map(yield* Effect.forEach(keys, importKey));
  keySets.set(teamDomain, {
    fetchedAt: yield* Clock.currentTimeMillis,
    keys: imported,
  });
  return imported;
});

const fetchKeys = Effect.fn("fetchAccessKeys")(function* fetchKeys(
  teamDomain: string,
) {
  const response = yield* HttpClient.get(
    `${teamDomain}/cdn-cgi/access/certs`,
  ).pipe(logRefusal(null));
  return yield* readKeys(teamDomain, response).pipe(
    logRefusal(response.status),
  );
});

const keyFor = Effect.fn("accessKey")(function* keyFor(
  teamDomain: string,
  kid: string,
) {
  const known = keySets.get(teamDomain);
  const age =
    (yield* Clock.currentTimeMillis) - (known?.fetchedAt ?? -Infinity);
  const cached = known?.keys.get(kid);
  if (cached !== undefined && age < KEYS_MAX_AGE_MILLIS) {
    return Option.some(cached);
  }
  if (age < KEYS_REFRESH_MILLIS) {
    return Option.none<CryptoKey>();
  }
  return Option.fromUndefinedOr((yield* fetchKeys(teamDomain)).get(kid));
});

const decodePart = <Codec extends Schema.Top>(schema: Codec, part: string) =>
  Effect.flatMap(Effect.fromResult(Base64Url.decodeString(part)), (text) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text),
  );

const sessionCookie = (request: Request): Option.Option<string> =>
  Option.fromUndefinedOr(
    (request.headers.get("cookie") ?? "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1),
  ).pipe(Option.filter((value) => value !== ""));

const crossSite = (request: Request): boolean => {
  const origin = request.headers.get("origin");
  return (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== new URL(request.url).origin)
  );
};

const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const accessToken = (request: Request): Option.Option<string> => {
  const header = request.headers.get("cf-access-jwt-assertion") ?? "";
  if (crossSite(request) && (header === "" || !READS.has(request.method))) {
    return Option.none();
  }
  return header === "" ? sessionCookie(request) : Option.some(header);
};

const verifiedEmail = Effect.fn("verifyAccessToken")(function* verifiedEmail(
  token: string,
  settings: AccessSettings,
  audience: string,
) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return Option.none<string>();
  }
  const [head = "", body = "", signature = ""] = parts;
  const header = yield* decodePart(Header, head);
  const claims = yield* decodePart(Claims, body);
  const key = yield* keyFor(settings.teamDomain, header.kid);
  if (Option.isNone(key)) {
    return Option.none<string>();
  }
  const signatureBytes = Result.getOrUndefined(Base64Url.decode(signature));
  if (signatureBytes === undefined) {
    return Option.none<string>();
  }
  const valid = yield* Effect.tryPromise(() =>
    crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key.value,
      Uint8Array.from(signatureBytes),
      new TextEncoder().encode(`${head}.${body}`),
    ),
  );
  const now = (yield* Clock.currentTimeMillis) / 1000;
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  const accepted =
    valid &&
    claims.iss === settings.teamDomain &&
    audiences.includes(audience) &&
    claims.exp > now &&
    (claims.nbf ?? 0) <= now + CLOCK_SKEW_SECONDS;
  return accepted ? Option.some(claims.email.toLowerCase()) : Option.none();
});

export const accessEmail = Effect.fn("accessEmail")(function* accessEmail(
  request: Request,
  settings: AccessSettings,
  audience: string,
) {
  const token = accessToken(request);
  if (Option.isNone(token)) {
    return Option.none<string>();
  }
  const email = yield* verifiedEmail(token.value, settings, audience).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  return Option.filter(email, (each) => settings.emails.includes(each));
});
