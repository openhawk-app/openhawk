import {
  Cause,
  Data,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Result,
} from "effect";

import { databaseLayer } from "../db/database.ts";
import type { Database, DatabaseEnv, DatabaseLayer } from "../db/database.ts";
import { WebCryptoLayer } from "./lib/crypto.ts";
import { FoldResult, FoldRunner } from "./storage/fold-runner.ts";
import { IDENTITY_NAMESPACE } from "./storage/identity-build.ts";
import {
  failureText,
  reportIdentityFailures,
} from "./storage/identity-failures.ts";
import type { LakeSeqQuery } from "./storage/identity-log.ts";
import { runIdentityPublisher } from "./storage/identity-publisher.ts";
import type { IdentityWriter, PurgeSummary } from "./storage/project-purge.ts";
import { purgeDeletedProjects } from "./storage/project-purge.ts";
import type { RetentionSummary } from "./storage/retention.ts";
import { enforceRetention } from "./storage/retention.ts";

export const runScheduled = <RetainError, PurgeError, ToRetain, ToPurge>(
  retain: Effect.Effect<RetentionSummary, RetainError, ToRetain>,
  purge: Effect.Effect<PurgeSummary, PurgeError, ToPurge>,
) =>
  Effect.gen(function* retainThenPurge() {
    const retained = yield* Effect.exit(retain);
    if (Exit.isSuccess(retained)) {
      yield* Effect.logInfo("retention enforced", retained.value);
    }
    const purged = yield* purge;
    yield* Effect.logInfo("deleted projects purged", purged);
    return yield* retained;
  });

class IdentityPublisherUnconfigured extends Data.TaggedError(
  "IdentityPublisherUnconfigured",
)<{ readonly message: string }> {}

interface Identities {
  readonly seqs: LakeSeqQuery;
  readonly identityBuilds: IdentityWriter;
}

interface Housekeeping<Requirements> {
  readonly identityBuilds: IdentityWriter;
  readonly maintainEvents: (
    database: Database,
  ) => Effect.Effect<{ readonly behind: boolean }, never, Requirements>;
}

const publishBuilds = ({ seqs, identityBuilds }: Identities, at: Date) =>
  Effect.gen(function* publish() {
    const writer = yield* identityBuilds;
    const run = yield* runIdentityPublisher(writer, seqs, at);
    yield* Effect.logInfo("identity builds published", {
      projects: run.published.length,
      kinds: run.published.map((result) => result.kind),
      compactions: run.compacted.map((entry) => entry.result.kind),
      collected: run.collected.builds.length,
    });
    const failures = new Map(
      [...run.published, ...run.compacted.map((entry) => entry.result)]
        .filter((result) => result.kind === "deferred")
        .map(({ projectId, error }) => [projectId, { projectId, error }]),
    );
    return [...failures.values()];
  });

export const publishIdentity = (identities: Identities, at: Date) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(publishBuilds(identities, at));
    const failures = Exit.isSuccess(exit)
      ? exit.value
      : [{ projectId: null, error: failureText(exit.cause) }];
    if (Exit.isFailure(exit)) {
      yield* Effect.logWarning("Identity run failed", ...failures);
    }
    yield* reportIdentityFailures(failures).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Identity status update failed", {
          error: Cause.pretty(cause),
        }),
      ),
    );
    return yield* Effect.asVoid(exit);
  });

class FoldFailed extends Data.TaggedError("FoldFailed")<{
  message: string;
}> {}

const foldTick = Effect.gen(function* () {
  const runner = yield* FoldRunner;
  const result = yield* Effect.mapError(
    runner.tick,
    ({ message }) => new FoldFailed({ message }),
  );
  if (FoldResult.$is("Overlapped")(result)) {
    return yield* Effect.logWarning(
      "Basin fold overlap skipped: a tick is running",
    );
  }
  const failed = FoldResult.$is("Failed")(result);
  yield* Effect.logInfo("Basin fold tick ended", {
    ok: !failed,
    status: result.report?.status,
  });
  return yield* failed
    ? Effect.fail(new FoldFailed({ message: result.error }))
    : Effect.void;
});

const withDatabase = <Value, Failure, Requirements>(
  database: DatabaseLayer,
  work: Effect.Effect<Value, Failure, Requirements>,
) =>
  Effect.scoped(
    Effect.flatMap(
      Layer.build(Layer.merge(database, WebCryptoLayer)),
      (services) => Effect.provideContext(work, services),
    ),
  );

const publishIdentityAfterFold = (
  database: Database,
  identities: Identities,
  at: Date,
) =>
  Effect.gen(function* () {
    if (Result.isFailure(database)) {
      return yield* new IdentityPublisherUnconfigured({
        message: `The identity publisher (namespace ${IDENTITY_NAMESPACE}) is not configured: ${database.failure.message}`,
      });
    }
    return yield* withDatabase(
      database.success,
      publishIdentity(identities, at),
    );
  });

const foldThenPublish = <
  Value,
  FoldError,
  FoldNeeds,
  PublishError,
  PublishNeeds,
>(
  fold: Effect.Effect<Value, FoldError, FoldNeeds>,
  publish: Effect.Effect<void, PublishError, PublishNeeds>,
) =>
  Effect.gen(function* () {
    const folded = yield* Effect.exit(fold);
    const published = yield* Effect.exit(publish);
    if (Exit.isFailure(folded)) {
      if (Exit.isFailure(published)) {
        yield* Effect.logError("identity build not published", published.cause);
      }
      return yield* Effect.failCause(folded.cause);
    }
    if (Exit.isFailure(published)) {
      return yield* Effect.failCause(published.cause);
    }
    return folded.value;
  });

const configuredFrom = (env: DatabaseEnv) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromUnknown(env),
  );

export const runProcessing = (
  at: Date,
  env: DatabaseEnv,
  identities: Identities,
) =>
  Effect.suspend(() =>
    foldThenPublish(
      foldTick,
      publishIdentityAfterFold(databaseLayer(env), identities, at),
    ),
  ).pipe(configuredFrom(env));

export const runHousekeeping = <Requirements>(
  at: Date,
  env: DatabaseEnv,
  { identityBuilds, maintainEvents }: Housekeeping<Requirements>,
) =>
  Effect.gen(function* () {
    const database = databaseLayer(env);
    const { behind } = yield* maintainEvents(database);
    if (Result.isFailure(database)) {
      return yield* database.failure;
    }
    return yield* withDatabase(
      database.success,
      Effect.asVoid(
        runScheduled(
          enforceRetention(at, undefined, behind),
          purgeDeletedProjects(undefined, identityBuilds),
        ),
      ),
    );
  }).pipe(configuredFrom(env));
