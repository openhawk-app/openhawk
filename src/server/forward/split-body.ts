import { Cause, Data, Deferred, Effect } from "effect";

export type DropReason =
  | "CopyFellBehind"
  | "CopyCut"
  | "PrimaryStoppedReading"
  | "RequestBodyFailed";

export class CopyDropped extends Data.TaggedError("CopyDropped")<{
  readonly reason: DropReason;
}> {}

export interface SplitBody {
  readonly primary: ReadableStream<Uint8Array> | null;
  readonly copy: ReadableStream<Uint8Array> | null;
  readonly dropped: Effect.Effect<never, CopyDropped>;
  readonly primaryStillReading: Effect.Effect<boolean>;
  readonly ended: Effect.Effect<void>;
  readonly primaryAnswered: Effect.Effect<void>;
  readonly primaryStopped: Effect.Effect<void>;
  readonly cut: Effect.Effect<void>;
}

class ReadFailed extends Data.TaggedError("ReadFailed")<{
  readonly error: unknown;
}> {}

const readOnPull = { highWaterMark: 0 };

type Source = "Flowing" | "Ended" | "Failed" | "Cancelled";

type Copy =
  | { readonly state: "Live" }
  | { readonly state: "Done" }
  | { readonly state: "Dropped"; readonly reason: DropReason };

const split = (
  stream: ReadableStream<Uint8Array>,
  lagLimit: number,
  run: <Value>(effect: Effect.Effect<Value>) => Promise<Value>,
): SplitBody => {
  const reader = stream.getReader();
  const queue: Uint8Array[] = [];
  const outcome = Deferred.makeUnsafe<never, CopyDropped>();
  const sourceEnded = Deferred.makeUnsafe<void>();
  let queued = 0;
  let source: Source = "Flowing";
  let copy: Copy = { state: "Live" };
  let copyWaiting = false;
  let primaryGone = false;
  let primaryAnswered = false;
  let toPrimary: ReadableStreamDefaultController<Uint8Array> | undefined;
  let toCopy: ReadableStreamDefaultController<Uint8Array> | undefined;
  let reading: Deferred.Deferred<void> | undefined;
  let changed = Deferred.makeUnsafe<void>();

  const wake = () => {
    const woken = changed;
    changed = Deferred.makeUnsafe();
    Deferred.doneUnsafe(woken, Effect.void);
  };

  const cancelIfUnread = () => {
    if (source === "Flowing" && primaryGone && copy.state !== "Live") {
      source = "Cancelled";
      reader.cancel().catch(() => null);
    }
  };

  const settle = (next: Exclude<Copy, { readonly state: "Live" }>) => {
    if (copy.state !== "Live") {
      return;
    }
    copy = next;
    queue.length = 0;
    queued = 0;
    if (next.state === "Dropped") {
      toCopy?.error(new CopyDropped({ reason: next.reason }));
      Deferred.doneUnsafe(
        outcome,
        Effect.fail(new CopyDropped({ reason: next.reason })),
      );
    }
    cancelIfUnread();
    wake();
  };

  const forPrimary = () => (primaryGone ? undefined : toPrimary);

  const append = (chunk: Uint8Array) => {
    if (copy.state !== "Live") {
      return;
    }
    if (
      queued + chunk.byteLength > lagLimit &&
      !(queued === 0 && copyWaiting)
    ) {
      settle({ state: "Dropped", reason: "CopyFellBehind" });
      return;
    }
    queue.push(new Uint8Array(chunk));
    queued += chunk.byteLength;
  };

  const onRead = (result: ReadableStreamReadResult<Uint8Array>) => {
    if (source !== "Flowing") {
      return;
    }
    if (result.done) {
      source = "Ended";
      Deferred.doneUnsafe(sourceEnded, Effect.void);
      forPrimary()?.close();
    } else {
      forPrimary()?.enqueue(result.value);
      append(result.value);
    }
    wake();
    cancelIfUnread();
  };

  const onFailure = (error: unknown) => {
    if (source !== "Flowing") {
      return;
    }
    source = "Failed";
    forPrimary()?.error(error);
    settle({
      state: "Dropped",
      reason:
        primaryGone || primaryAnswered
          ? "PrimaryStoppedReading"
          : "RequestBodyFailed",
    });
  };

  const readOnce = (settled: Deferred.Deferred<void>) =>
    Effect.tryPromise({
      try: () => reader.read(),
      catch: (error) => new ReadFailed({ error }),
    }).pipe(
      Effect.match({
        onSuccess: onRead,
        onFailure: ({ error }) => {
          onFailure(error);
        },
      }),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onFailure(Cause.squash(cause));
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          reading = undefined;
          Deferred.doneUnsafe(settled, Effect.void);
        }),
      ),
    );

  const sharedRead = () => {
    if (reading !== undefined) {
      return reading;
    }
    const settled = Deferred.makeUnsafe<void>();
    reading = settled;
    Effect.runFork(readOnce(settled));
    return settled;
  };

  const pull = Effect.suspend(() =>
    source === "Flowing" ? Deferred.await(sharedRead()) : Effect.void,
  );

  const nextChange = Effect.suspend(() =>
    primaryGone ? pull : Deferred.await(changed),
  );

  const feed = (
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (copy.state !== "Live") {
        return Effect.void;
      }
      const chunk = queue.shift();
      if (chunk !== undefined) {
        queued -= chunk.byteLength;
        controller.enqueue(chunk);
        return Effect.void;
      }
      if (source === "Ended") {
        settle({ state: "Done" });
        controller.close();
        return Effect.void;
      }
      if (source !== "Flowing") {
        return Effect.void;
      }
      copyWaiting = true;
      return nextChange.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            copyWaiting = false;
          }),
        ),
        Effect.andThen(feed(controller)),
      );
    });

  const stopPrimary = () => {
    if (!primaryGone) {
      primaryGone = true;
      wake();
      cancelIfUnread();
    }
  };

  return {
    primary: new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          toPrimary = controller;
        },
        pull: () => (primaryGone ? Promise.resolve() : run(pull)),
        cancel: stopPrimary,
      },
      readOnPull,
    ),
    copy: new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          toCopy = controller;
        },
        pull: (controller) => run(feed(controller)),
        cancel: () => {
          settle({ state: "Done" });
        },
      },
      readOnPull,
    ),
    dropped: Deferred.await(outcome),
    primaryStillReading: Effect.sync(
      () => source === "Flowing" && !primaryGone,
    ),
    ended: Deferred.await(sourceEnded),
    primaryAnswered: Effect.sync(() => {
      primaryAnswered = true;
    }),
    primaryStopped: Effect.sync(stopPrimary),
    cut: Effect.sync(() => {
      settle({ state: "Dropped", reason: "CopyCut" });
    }),
  };
};

const NO_BODY: SplitBody = {
  primary: null,
  copy: null,
  dropped: Effect.never,
  primaryStillReading: Effect.succeed(false),
  ended: Effect.void,
  primaryAnswered: Effect.void,
  primaryStopped: Effect.void,
  cut: Effect.void,
};

export const splitBody = (
  source: ReadableStream<Uint8Array> | null,
  lagLimit: number,
): Effect.Effect<SplitBody> =>
  source === null
    ? Effect.succeed(NO_BODY)
    : Effect.map(Effect.context(), (context) =>
        split(source, lagLimit, Effect.runPromiseWith(context)),
      );
