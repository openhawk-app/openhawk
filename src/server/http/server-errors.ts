import {
  Cause,
  Context,
  Effect,
  Exit,
  Logger,
  Option,
  Predicate,
} from "effect";
import { constVoid } from "effect/Function";
import { HttpRouter, HttpServerError, HttpServerRequest } from "effect/http";

export interface ServerError {
  readonly method: string;
  readonly route: string;
  readonly status: number;
  readonly reason: string;
  readonly error: string;
}

const ERROR_CODE = /^(?:[A-Z][A-Z\d_]{2,}|[\dA-Z]{5})$/u;

const field = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;

const tagsOf = (value: unknown): readonly string[] => {
  const tag = field(value, "_tag");
  if (typeof tag !== "string") {
    return value instanceof Error ? [value.name] : [];
  }
  const detail = [field(value, "stage"), field(value, "code")].filter(
    (part): part is string => typeof part === "string",
  );
  return [tag, ...detail, ...tagsOf(field(value, "cause"))];
};

const errorOf = (value: unknown): string => {
  const inner = field(value, "cause");
  const deeper = inner === undefined ? "" : errorOf(inner);
  if (deeper !== "") {
    return deeper;
  }
  const own = field(value, "logText");
  if (typeof own === "string") {
    return own;
  }
  const code = field(value, "code");
  return typeof code === "string" && ERROR_CODE.test(code) ? code : "";
};

export const safeFailure = (failure: unknown) => {
  const tags = tagsOf(failure);
  return {
    reason: tags.length > 0 ? tags.join(".") : "defect",
    error: errorOf(failure),
  };
};

const describe = (cause: Cause.Cause<unknown> | undefined) => {
  const reasons = cause?.reasons ?? [];
  const reason =
    reasons.find((each) => !Cause.isInterruptReason(each)) ?? reasons[0];
  if (reason === undefined) {
    return { reason: "response", error: "" };
  }
  if (Cause.isInterruptReason(reason)) {
    return { reason: "Interrupt", error: "" };
  }
  const failure = Cause.isFailReason(reason) ? reason.error : reason.defect;
  return safeFailure(failure);
};

const errorLine = Logger.withConsoleError(Logger.formatJson);

const asErrorLines = (loggers: ReadonlySet<Logger.Logger<unknown, unknown>>) =>
  new Set(
    [...loggers].map((logger) =>
      logger === Logger.defaultLogger ? errorLine : logger,
    ),
  );

export const logServerError = (error: ServerError) =>
  Effect.logError("server_error").pipe(
    Effect.annotateLogs({ ...error }),
    Effect.updateService(Logger.CurrentLoggers, asErrorLines),
  );

export const serverErrorOf = (answer: {
  readonly method: string;
  readonly route: string;
  readonly status: number;
  readonly cause: Cause.Cause<unknown> | undefined;
}): ServerError => ({
  method: answer.method,
  route: answer.route,
  status: answer.status,
  ...describe(answer.cause),
});

interface Failure {
  readonly note: (cause: Cause.Cause<unknown>) => void;
}

const CurrentFailure = Context.Reference<Failure>("openhawk/CurrentFailure", {
  defaultValue: () => ({ note: constVoid }),
});

export const answeredFailure = (cause: Cause.Cause<unknown>) =>
  Effect.map(Effect.service(CurrentFailure), (failure) => {
    failure.note(cause);
  });

const UNMATCHED = "unmatched";

const statusOf = (exit: Exit.Exit<{ readonly status: number }, unknown>) =>
  Exit.isSuccess(exit)
    ? Effect.succeed(exit.value.status)
    : Effect.map(
        HttpServerError.causeResponse(exit.cause),
        ([response]) => response.status,
      );

export const ServerErrors = HttpRouter.middleware(
  (answer) =>
    Effect.gen(function* serverErrors() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      let noted: Cause.Cause<unknown> | undefined;
      let route = UNMATCHED;
      const exit = yield* answer.pipe(
        Effect.onExit(() =>
          Effect.map(Effect.serviceOption(HttpRouter.RouteContext), (found) => {
            route = Option.match(found, {
              onNone: () => UNMATCHED,
              onSome: (context) => context.route.path,
            });
          }),
        ),
        Effect.provideService(CurrentFailure, {
          note: (cause) => {
            noted = cause;
          },
        }),
        Effect.exit,
      );
      const status = yield* statusOf(exit);
      if (status >= 500) {
        yield* logServerError(
          serverErrorOf({
            method: request.method,
            route,
            status,
            cause: noted ?? (Exit.isFailure(exit) ? exit.cause : undefined),
          }),
        );
      }
      return yield* exit;
    }),
  { global: true },
);
