import { Effect, Schema } from "effect";

import { cleanProperties } from "../lib/clean-text.ts";
import type { AiEvent } from "./enrichment.bundle.js";

type Properties = Readonly<Record<string, unknown>>;

const storable = (properties: Properties): Properties =>
  Object.fromEntries(
    Object.entries(cleanProperties(properties)).map(([name, value]) => [
      name,
      typeof value === "number" && !Number.isFinite(value) ? null : value,
    ]),
  );

const startsWithSystem = Schema.is(
  Schema.TupleWithRest(
    Schema.Tuple([Schema.Struct({ role: Schema.Literal("system") })]),
    [Schema.Unknown],
  ),
);

const unconverted = (sent: Properties, done: Properties): Properties => {
  const { events, "gen_ai.system_instructions": instructions } = sent;
  return {
    ...(events === undefined ||
    done["$ai_input"] !== undefined ||
    done["$ai_output_choices"] !== undefined
      ? {}
      : { events }),
    ...(instructions === undefined || startsWithSystem(done["$ai_input"])
      ? {}
      : { "gen_ai.system_instructions": instructions }),
  };
};

type Process = (event: AiEvent, searches?: Map<string, unknown>) => AiEvent;

const unprocessed: Process = (event) => event;

export const aiEventProcessor = (
  load: () => Promise<{ readonly processEvent: Process }> = () =>
    import("./enrichment.bundle.js"),
) =>
  Effect.tryPromise(load).pipe(
    Effect.map(({ processEvent }): Process => {
      const searches = new Map<string, unknown>();
      return (event) => processEvent(event, searches);
    }),
    Effect.catch((error) =>
      Effect.as(
        Effect.logError(
          "AI events are stored without their costs, and OpenTelemetry events also without their model, tokens and event name",
          { error: String(error.cause) },
        ),
        unprocessed,
      ),
    ),
  );

export const enrichAiEvent = (
  processEvent: Process,
  sentName: string,
  sent: Properties,
) =>
  Effect.suspend(() => {
    const event: AiEvent = { event: sentName, properties: { ...sent } };
    return Effect.try(() => processEvent(event)).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("AI event stored without its details", {
            event: sentName,
            error: String(error.cause),
          }),
          { event: sentName, properties: sent },
        ),
      ),
      Effect.map(({ event: name, properties }) => ({
        name,
        properties: storable({
          ...properties,
          ...unconverted(sent, properties),
        }),
      })),
    );
  });
