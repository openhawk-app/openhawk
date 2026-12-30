import { Schema } from "effect";

const Frame = Schema.Struct({
  chunk_id: Schema.optional(Schema.Unknown),
  line: Schema.optional(Schema.Unknown),
  column: Schema.optional(Schema.Unknown),
  filename: Schema.optional(Schema.NullOr(Schema.String)),
  abs_path: Schema.optional(Schema.NullOr(Schema.String)),
  module: Schema.optional(Schema.NullOr(Schema.String)),
  function: Schema.optional(Schema.NullOr(Schema.String)),
  in_app: Schema.optional(Schema.NullOr(Schema.Boolean)),
  resolved: Schema.optional(Schema.NullOr(Schema.Boolean)),
  source: Schema.optional(Schema.NullOr(Schema.String)),
  resolved_anonymous: Schema.optional(Schema.Unknown),
  resolved_unnamed: Schema.optional(Schema.Unknown),
  resolved_name: Schema.optional(Schema.NullOr(Schema.String)),
  resolve_failure: Schema.optional(Schema.Unknown),
  lineno: Schema.optional(Schema.Unknown),
  colno: Schema.optional(Schema.Unknown),
  platform: Schema.optional(Schema.Unknown),
  mangled_name: Schema.optional(Schema.NullOr(Schema.String)),
  lang: Schema.optional(Schema.NullOr(Schema.String)),
});
export type Frame = typeof Frame.Type;

export const Exception = Schema.Struct({
  id: Schema.optional(Schema.Unknown),
  mechanism: Schema.optional(Schema.Unknown),
  type: Schema.optional(Schema.NullOr(Schema.String)),
  value: Schema.optional(Schema.NullOr(Schema.String)),
  stacktrace: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        type: Schema.optional(Schema.Unknown),
        frames: Schema.optional(Schema.NullOr(Schema.Array(Frame))),
      }),
    ),
  ),
});
export type Exception = typeof Exception.Type;

export const PROCESSED = "processed";

export const hasSource = ({ platform, resolved }: Frame): boolean =>
  platform === PROCESSED || (resolved === true && platform !== "custom");

export const sentFile = (frame: Frame): string | undefined =>
  (frame.platform === "dart" ? frame.abs_path : undefined) ??
  frame.filename ??
  undefined;

const processed = (frame: Frame): Frame => ({
  ...frame,
  platform: PROCESSED,
  function: frame.mangled_name,
});

export const withProcessedFrames = (exception: Exception): Exception => {
  const { stacktrace } = exception;
  return stacktrace?.type === "resolved" && stacktrace.frames
    ? {
        ...exception,
        stacktrace: {
          ...stacktrace,
          frames: stacktrace.frames.map((frame) => processed(frame)),
        },
      }
    : exception;
};
