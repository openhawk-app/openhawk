import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { Array, Clock, Effect, Layer, Option, Schema } from "effect";

import { batchWhile, D1, untilSettled, valuesOf } from "../db/d1.ts";
import { errorTrackingSymbolSets as symbolSets } from "../db/tables/sqlite/core.ts";
import { now } from "../db/tables/sqlite/time.ts";
import { isoAt } from "../server/lib/time.ts";
import {
  ExistingSet,
  LONG_EXPIRED,
  PendingUpload,
  staleBefore,
  StoredSet,
  SymbolSets,
  UploadedSet,
} from "./symbol-sets.ts";
import type {
  FinishedUpload,
  UploadPlan,
  UploadStart,
  Wanted,
} from "./symbol-sets.ts";

const Snapshot = Schema.Tuple([
  Schema.Tuple([Schema.Struct({ stored: Schema.String })]),
]);
const decodeExisting = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(ExistingSet)),
);

const existing = {
  id: symbolSets.id,
  ref: symbolSets.ref,
  releaseId: symbolSets.releaseId,
  contentHash: symbolSets.contentHash,
  storageKey: symbolSets.storageKey,
  pendingKey: symbolSets.pendingKey,
};

const snapshotOf = ({ projectId, refs }: UploadStart) => sql`
  select json_group_array(json_object('id', id, 'ref', ref,
    'releaseId', release_id, 'contentHash', content_hash,
    'storageKey', storage_key, 'pendingKey', pending_key)) as stored
  from (
    select * from error_tracking_symbol_sets
    where project_id = ${projectId} and ref in ${valuesOf(refs)}
    order by ref
  )
`;

const matching = (wanted: readonly Wanted[]) => sql`
  select s.rowid from json_each(${JSON.stringify(wanted)}) w
  cross join error_tracking_symbol_sets s
  where s.project_id = w.value ->> 'project_id' and s.ref = w.value ->> 'ref'
`;

const markUsed = (used: readonly Wanted[], at: number) => sql`
  update error_tracking_symbol_sets set last_used = ${isoAt(at)}
  where rowid in (${matching(used)})
    and (last_used is null or last_used < ${isoAt(staleBefore(at))})
`;

const startStatements = (
  { projectId, refs, ttlSeconds }: UploadStart,
  plan: UploadPlan,
  at: number,
) => {
  const expires = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now',
    ${`+${ttlSeconds} seconds`})`;
  const listOf = (isReplacing: boolean) =>
    JSON.stringify(
      plan.issued.filter(({ replacing }) => replacing === isReplacing),
    );
  return [
    sql`
      update error_tracking_symbol_sets as s
      set release_id = bound.value ->> 'releaseId'
      from json_each(${JSON.stringify(plan.bound)}) bound
      where s.id = bound.value ->> 'id' and +s.project_id = ${projectId}
    `,
    sql`
      insert into error_tracking_symbol_sets as s (id, project_id, ref,
        release_id, storage_key, content_length, upload_token_hash,
        upload_expires_at)
      select value ->> 'id', ${projectId}, value ->> 'ref',
        value ->> 'releaseId', value ->> 'storageKey',
        value ->> 'contentLength', value ->> 'tokenHash', ${expires}
      from json_each(${listOf(false)}) where true
      on conflict (project_id, ref) do update set
        release_id = coalesce(s.release_id, excluded.release_id),
        storage_key = excluded.storage_key,
        content_hash = null,
        content_length = excluded.content_length,
        pending_key = null,
        pending_length = null,
        upload_token_hash = excluded.upload_token_hash,
        upload_expires_at = excluded.upload_expires_at
    `,
    sql`
      update error_tracking_symbol_sets as s set
        pending_key = staged.value ->> 'storageKey',
        pending_length = staged.value ->> 'contentLength',
        upload_token_hash = staged.value ->> 'tokenHash',
        upload_expires_at = ${expires}
      from json_each(${listOf(true)}) staged
      where s.id = staged.value ->> 'id' and +s.project_id = ${projectId}
    `,
    sql`
      insert into error_tracking_symbol_sets
        (project_id, ref, storage_key, created_at)
      select ${projectId}, 'replaced:' || value, value, ${LONG_EXPIRED}
      from json_each(${JSON.stringify(plan.replaced)})
    `,
    markUsed(
      refs.map((ref) => ({ project_id: projectId, ref })),
      at,
    ),
  ];
};

const start =
  (database: D1["Service"]) =>
  <Plan extends UploadPlan, Failure, Requires>(
    request: UploadStart,
    planOf: (
      found: readonly ExistingSet[],
    ) => Effect.Effect<Plan, Failure, Requires>,
  ) => {
    const snapshot = snapshotOf(request);
    return untilSettled(
      Effect.gen(function* () {
        const [[{ stored }]] = yield* Schema.decodeUnknownEffect(Snapshot)(
          yield* database.batch([snapshot]),
        );
        const plan = yield* planOf(yield* decodeExisting(stored));
        const written = yield* batchWhile(
          database,
          sql`(${snapshot}) = ${stored}`,
          startStatements(request, plan, yield* Clock.currentTimeMillis),
        );
        return Option.map(written, () => ({
          plan,
          ids: new Map(plan.issued.map(({ ref, id }) => [ref, id])),
        }));
      }),
    );
  };

const finish =
  (database: D1["Service"]) => (uploads: readonly FinishedUpload[]) => {
    const sent = sql`json_each(${JSON.stringify(uploads)}) sent`;
    const old = sql`
      ${sent} cross join error_tracking_symbol_sets s
      where s.id = lower(sent.value ->> 'id')
        and +s.project_id = sent.value ->> 'projectId'
        and s.storage_key = sent.value ->> 'storageKey'
        and s.pending_key is (sent.value ->> 'pendingKey')
    `;
    return Effect.map(
      batchWhile(
        database,
        sql`(select count(*) from ${old}) = ${uploads.length}`,
        [
          sql`
            insert into error_tracking_symbol_sets
              (project_id, ref, storage_key, created_at)
            select s.project_id, 'replaced:' || s.storage_key, s.storage_key,
              ${LONG_EXPIRED}
            from ${old} and s.pending_key is not null
          `,
          sql`
            update error_tracking_symbol_sets as s set
              storage_key = coalesce(s.pending_key, s.storage_key),
              content_length = case when s.pending_key is null
                then s.content_length else s.pending_length end,
              pending_key = null, pending_length = null,
              content_hash = sent.value ->> 'contentHash',
              upload_token_hash = null, upload_expires_at = null
            from ${sent} where s.id = lower(sent.value ->> 'id')
          `,
        ],
      ),
      Option.isSome,
    );
  };

export const SymbolSetsD1 = Layer.effect(
  SymbolSets,
  Effect.map(D1, (database) => {
    const { batch, db, rows } = database;
    return SymbolSets.of({
      existing: (projectId, refs) =>
        rows(
          ExistingSet,
          db
            .select(existing)
            .from(symbolSets)
            .where(
              and(
                eq(symbolSets.projectId, projectId),
                inArray(symbolSets.ref, valuesOf(refs)),
              ),
            )
            .orderBy(asc(symbolSets.ref)),
        ),
      start: start(database),
      pending: ({ projectId, id, tokenHash }) =>
        Effect.map(
          rows(
            PendingUpload,
            db
              .select({
                storageKey:
                  sql`coalesce(${symbolSets.pendingKey}, ${symbolSets.storageKey})`
                    .mapWith(String)
                    .as("upload_key"),
                contentLength: sql`case when ${symbolSets.pendingKey} is null
                    then ${symbolSets.contentLength}
                    else ${symbolSets.pendingLength} end`
                  .mapWith(symbolSets.contentLength)
                  .as("upload_length"),
              })
              .from(symbolSets)
              .where(
                and(
                  eq(symbolSets.id, id.toLowerCase()),
                  eq(symbolSets.projectId, projectId),
                  eq(symbolSets.uploadTokenHash, tokenHash),
                  gt(symbolSets.uploadExpiresAt, now),
                ),
              ),
          ),
          Array.head,
        ),
      byIds: (projectId, ids) =>
        rows(
          StoredSet,
          db
            .select({
              id: symbolSets.id,
              storageKey: symbolSets.storageKey,
              pendingKey: symbolSets.pendingKey,
            })
            .from(symbolSets)
            .where(
              and(
                eq(symbolSets.projectId, projectId),
                inArray(symbolSets.id, valuesOf(ids)),
              ),
            ),
        ),
      finish: finish(database),
      uploaded: (wanted) =>
        rows(
          UploadedSet,
          db
            .select({
              projectId: symbolSets.projectId,
              ref: symbolSets.ref,
              storageKey: symbolSets.storageKey,
              contentHash: symbolSets.contentHash,
              contentLength: symbolSets.contentLength,
            })
            .from(symbolSets)
            .where(
              and(
                sql`rowid in (${matching(wanted)})`,
                isNotNull(symbolSets.contentHash),
              ),
            ),
        ),
      markUsed: (used) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Effect.asVoid(batch([markUsed(used, at)])),
        ),
    });
  }),
);
