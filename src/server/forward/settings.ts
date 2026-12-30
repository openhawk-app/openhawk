import { Config, Data, Effect, Option } from "effect";

export type Forwarding =
  | { readonly state: "Off" }
  | { readonly state: "On"; readonly origin: string };

export class InvalidForwarding extends Data.TaggedError("InvalidForwarding")<{
  readonly message: string;
}> {}

const originOf = (value: string) => {
  const url = URL.parse(value);
  return url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.href === `${url.origin}/`
    ? Option.some(url.origin)
    : Option.none();
};

const invalid = () =>
  new InvalidForwarding({
    message:
      "FORWARD_TO must be an http(s) origin with no path, like https://us.i.example.com.",
  });

export const forwarding: Effect.Effect<Forwarding, InvalidForwarding> =
  Effect.gen(function* readForwarding() {
    const value = yield* Config.option(Config.String("FORWARD_TO")).pipe(
      Effect.mapError(invalid),
    );
    if (Option.isNone(value) || value.value === "") {
      return { state: "Off" };
    }
    const origin = originOf(value.value);
    if (Option.isNone(origin)) {
      return yield* invalid();
    }
    return { state: "On", origin: origin.value };
  });
