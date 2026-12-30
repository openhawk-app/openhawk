import { Data, Effect, Option, Result } from "effect";
import { Base64 } from "effect/encoding";

import { MAX_BODY_BYTES } from "../ingest/decode-body.ts";
import { decodeForgivingBase64 } from "../lib/base64.ts";
import { compress, decompressWithin } from "../lib/compression.ts";
import { inflateZstd, ZstdTooLarge } from "../lib/zstd.ts";

const MAX_BYTES = 28 * 1024 * 1024;
const MAX_FORM_FIELDS = 1000;
const MASK = 0x78;
const GZIP_MAGIC = [0x1f, 0x8b];
const PERSONAL_KEY_FIELD = "personal_api_key";
const PREFIX = String.raw`(?:p|\\u0070)(?:h|\\u0068)(?:x|\\u0078)(?:_|\\u005[Ff])`;
const KEY_CHARACTER = String.raw`(?:[\w-]|\\u00(?:2[Dd]|3\d|[46][1-9A-Fa-f]|5[\dAaFf]|7[\dAa]))`;
const SECRETS = new RegExp(
  String.raw`(?<=${PREFIX})${KEY_CHARACTER}{43,}|(?<="${PERSONAL_KEY_FIELD}"\s*:\s*")(?:[^"\\]|\\.)+`,
  "gu",
);
const WHITE_SPACE: ReadonlySet<number> = new Set([0x09, 0x0a, 0x0d, 0x20]);
const STARTS_BASE64 = /[\dA-Za-z+/]/u;

export class BodyTooLarge extends Data.TaggedError("BodyTooLarge") {}

export const BODY_LIMIT = {
  maxBytes: MAX_BYTES,
  onTooLarge: () => new BodyTooLarge(),
};

const masked = (bytes: Uint8Array): Uint8Array => {
  const secrets = new TextDecoder("windows-1252")
    .decode(bytes)
    .matchAll(SECRETS);
  let clean = bytes;
  for (const { 0: secret, index } of secrets) {
    clean = clean === bytes ? new Uint8Array(bytes) : clean;
    clean.fill(MASK, index, index + secret.length);
  }
  return clean;
};

const maskedBase64 = (text: string): string => {
  const packed = Result.getOrUndefined(
    decodeForgivingBase64(text.replaceAll(" ", "+")),
  );
  if (packed === undefined) {
    return text;
  }
  const opened = masked(packed);
  return opened === packed ? text : Base64.encode(opened);
};

const maskedText = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  const clean = masked(bytes);
  return clean === bytes ? maskedBase64(text) : new TextDecoder().decode(clean);
};

const maskedField = (field: string): string => {
  const [[name, value] = ["", ""]] = new URLSearchParams(`&${field}`);
  const clean = name === PERSONAL_KEY_FIELD ? "" : maskedText(value);
  return clean === value
    ? field
    : new URLSearchParams([[name, clean]]).toString();
};

const maskedForm = (text: string): string => {
  const parts: string[] = [];
  let kept = 0;
  let start = 0;
  while (start < text.length) {
    const next = text.indexOf("&", start);
    const end = next === -1 ? text.length : next;
    if (end - start > PERSONAL_KEY_FIELD.length) {
      const field = text.slice(start, end);
      const clean = maskedField(field);
      if (clean !== field) {
        parts.push(text.slice(kept, start), clean);
        kept = end;
      }
    }
    start = end + 1;
  }
  return parts.length === 0 ? text : [...parts, text.slice(kept)].join("");
};

const maskedPayload = (bytes: Uint8Array, contentType: string) => {
  const isForm = contentType.startsWith("application/x-www-form-urlencoded");
  const first = bytes.find((byte) => !WHITE_SPACE.has(byte)) ?? 0;
  const isBase64 = !isForm && STARTS_BASE64.test(String.fromCodePoint(first));
  if (!isForm && !isBase64) {
    return Effect.succeed(masked(bytes));
  }
  if (bytes.byteLength > MAX_BODY_BYTES) {
    return Effect.fail(new BodyTooLarge());
  }
  const clean = masked(bytes);
  const text = new TextDecoder().decode(clean);
  if (isForm && text.split("&", MAX_FORM_FIELDS + 1).length > MAX_FORM_FIELDS) {
    return Effect.fail(new BodyTooLarge());
  }
  const readable = isForm ? maskedForm(text) : maskedBase64(text);
  return Effect.succeed(
    readable === text ? clean : new TextEncoder().encode(readable),
  );
};

class Unreadable extends Data.TaggedError("Unreadable") {}

const unzip = (bytes: Uint8Array, format: "gzip" | "deflate") =>
  decompressWithin(bytes, format, () => new Unreadable(), BODY_LIMIT);

const unpacked = (bytes: Uint8Array, encoding: string) => {
  if (encoding === "zstd") {
    return Effect.mapError(
      Effect.fromResult(inflateZstd(bytes, MAX_BYTES)),
      (error) =>
        error instanceof ZstdTooLarge ? new BodyTooLarge() : new Unreadable(),
    );
  }
  if (encoding === "deflate") {
    return unzip(bytes, "deflate");
  }
  return GZIP_MAGIC.every((byte, at) => bytes[at] === byte)
    ? unzip(bytes, "gzip")
    : Effect.fail(new Unreadable());
};

export const withoutPersonalKeys = (bytes: Uint8Array, headers: Headers) =>
  Effect.gen(function* () {
    const contentType = headers.get("content-type") ?? "";
    const encoding = (headers.get("content-encoding") ?? "").toLowerCase();
    const inner = yield* unpacked(bytes, encoding).pipe(
      Effect.map(Option.some),
      Effect.catchTag("Unreadable", () => Effect.succeedNone),
    );
    if (Option.isNone(inner)) {
      return { bytes: yield* maskedPayload(bytes, contentType) };
    }
    const clean = yield* maskedPayload(inner.value, contentType);
    if (clean === inner.value) {
      return { bytes };
    }
    const format = encoding === "deflate" ? "deflate" : "gzip";
    return {
      bytes: yield* Effect.orDie(compress(clean, format, (cause) => cause)),
      ...(encoding === "zstd" ? { encoding: format } : {}),
    };
  });
