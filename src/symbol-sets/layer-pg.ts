import { Clock, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import { isUniqueViolation } from "../db/failure.ts";
import { Sql } from "../db/pg.ts";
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
  IssuedUpload,
  UploadPlan,
  UploadStart,
  Wanted,
} from "./symbol-sets.ts";

const START_RETRIES = 20;

const Id = Schema.Struct({ id: Schema.String });

const existing =
  (sql: Sql) =>
  (projectId: number, refs: readonly string[], lock = false) =>
    refs.length === 0
      ? Effect.succeed([])
      : SqlSchema.findAll({
          Request: Schema.Void,
          Result: ExistingSet,
          execute: () => sql`
            select id::text as id, ref, release_id::text as "releaseId",
              content_hash as "contentHash", storage_key as "storageKey",
              pending_key as "pendingKey"
            from error_tracking_symbol_sets
            where project_id = ${projectId} and ref in ${sql.in(refs)}
            order by ref
            ${lock ? sql`for no key update` : sql``}
          `,
        })();

const markUsed = (sql: Sql) => (used: readonly Wanted[]) =>
  used.length === 0
    ? Effect.void
    : Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        yield* sql`
          update error_tracking_symbol_sets s
          set last_used = ${isoAt(now)}::timestamptz
          from jsonb_to_recordset(${JSON.stringify(used)}::jsonb)
            as w(project_id bigint, ref text)
          where w.project_id = s.project_id and w.ref = s.ref
            and (s.last_used is null
              or s.last_used < ${isoAt(staleBefore(now))}::timestamptz)
        `;
      });

const issue = (
  sql: Sql,
  { projectId, ttlSeconds }: UploadStart,
  upload: IssuedUpload,
) =>
  SqlSchema.findOne({
    Request: Schema.Void,
    Result: Id,
    execute: () => sql`
      insert into error_tracking_symbol_sets as s (id, project_id, ref,
        release_id, storage_key, content_length, upload_token_hash,
        upload_expires_at)
      values (${upload.id}::uuid, ${projectId}, ${upload.ref},
        ${upload.releaseId}::uuid, ${upload.storageKey},
        ${upload.contentLength}, ${upload.tokenHash},
        now() + make_interval(secs => ${ttlSeconds}))
      on conflict (id) do update set
        release_id = coalesce(s.release_id, excluded.release_id),
        storage_key = excluded.storage_key,
        content_hash = null,
        content_length = excluded.content_length,
        pending_key = null,
        pending_length = null,
        upload_token_hash = excluded.upload_token_hash,
        upload_expires_at = excluded.upload_expires_at
      returning id::text as id
    `,
  })();

const stageReplacement = (
  sql: Sql,
  { projectId, ttlSeconds }: UploadStart,
  upload: IssuedUpload,
) =>
  SqlSchema.findOne({
    Request: Schema.Void,
    Result: Id,
    execute: () => sql`
      update error_tracking_symbol_sets set
        pending_key = ${upload.storageKey},
        pending_length = ${upload.contentLength},
        upload_token_hash = ${upload.tokenHash},
        upload_expires_at = now() + make_interval(secs => ${ttlSeconds})
      where id = ${upload.id}::uuid and project_id = ${projectId}
      returning id::text as id
    `,
  })();

const start =
  (sql: Sql) =>
  <Plan extends UploadPlan, Failure, Requires>(
    request: UploadStart,
    planOf: (
      found: readonly ExistingSet[],
    ) => Effect.Effect<Plan, Failure, Requires>,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const { projectId, refs } = request;
          const plan = yield* planOf(
            yield* existing(sql)(projectId, refs, true),
          );
          yield* Effect.forEach(
            plan.bound,
            ({ id, releaseId }) => sql`
              update error_tracking_symbol_sets set release_id = ${releaseId}::uuid
              where id = ${id}::uuid and project_id = ${projectId}
            `,
            { discard: true },
          );
          yield* sql`
            insert into error_tracking_symbol_sets
              (project_id, ref, storage_key, created_at)
            select ${projectId}, 'replaced:' || key, key, ${LONG_EXPIRED}::timestamptz
            from jsonb_array_elements_text(${JSON.stringify(plan.replaced)}::jsonb) key
          `;
          const ids = yield* Effect.forEach(plan.issued, (upload) =>
            Effect.map(
              upload.replacing
                ? stageReplacement(sql, request, upload)
                : issue(sql, request, upload),
              ({ id }) => [upload.ref, id] as const,
            ),
          );
          yield* markUsed(sql)(
            refs.map((ref) => ({ project_id: projectId, ref })),
          );
          return { plan, ids: new Map(ids) };
        }),
      )
      .pipe(Effect.retry({ while: isUniqueViolation, times: START_RETRIES }));

const finish = (sql: Sql) => (uploads: readonly FinishedUpload[]) =>
  Effect.map(
    sql`
      with old as (
        select s.id, s.project_id, s.storage_key, s.pending_key,
          s.pending_length, sent."contentHash" as content_hash
        from jsonb_to_recordset(${JSON.stringify(uploads)}::jsonb)
          as sent("projectId" bigint, id uuid, "storageKey" text,
            "pendingKey" text, "contentHash" text)
        join error_tracking_symbol_sets s
          on s.id = sent.id and s.project_id = sent."projectId"
            and s.storage_key = sent."storageKey"
            and s.pending_key is not distinct from sent."pendingKey"
        order by s.ref
        for update of s
      ), finished as (
        select * from old
        where (select count(*) from old) = ${uploads.length}::int
      ), replaced as (
        insert into error_tracking_symbol_sets
          (project_id, ref, storage_key, created_at)
        select project_id, 'replaced:' || storage_key, storage_key,
          ${LONG_EXPIRED}::timestamptz
        from finished where pending_key is not null
      )
      update error_tracking_symbol_sets s set
        storage_key = coalesce(finished.pending_key, finished.storage_key),
        content_length = case when finished.pending_key is null
          then s.content_length else finished.pending_length end,
        pending_key = null, pending_length = null,
        content_hash = finished.content_hash,
        upload_token_hash = null, upload_expires_at = null
      from finished
      where s.id = finished.id
      returning s.id
    `,
    (rows) => rows.length === uploads.length,
  );

export const SymbolSetsPg = Layer.effect(
  SymbolSets,
  Effect.map(Sql, (sql) =>
    SymbolSets.of({
      existing: (projectId, refs) => existing(sql)(projectId, refs),
      start: start(sql),
      pending: ({ projectId, id, tokenHash }) =>
        SqlSchema.findOneOption({
          Request: Schema.Void,
          Result: PendingUpload,
          execute: () => sql`
            select coalesce(pending_key, storage_key) as "storageKey",
              (case when pending_key is null then content_length
                else pending_length end)::float8 as "contentLength"
            from error_tracking_symbol_sets
            where id = ${id}::uuid and project_id = ${projectId}
              and upload_token_hash = ${tokenHash}
              and upload_expires_at > now()
          `,
        })(),
      byIds: (projectId, ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : SqlSchema.findAll({
              Request: Schema.Void,
              Result: StoredSet,
              execute: () => sql`
                select id::text as id, storage_key as "storageKey",
                  pending_key as "pendingKey"
                from error_tracking_symbol_sets
                where project_id = ${projectId} and id::text in ${sql.in(ids)}
              `,
            })(),
      finish: finish(sql),
      uploaded: (wanted) =>
        wanted.length === 0
          ? Effect.succeed([])
          : SqlSchema.findAll({
              Request: Schema.Void,
              Result: UploadedSet,
              execute: () => sql`
                select s.project_id::float8 as "projectId", s.ref,
                  s.storage_key as "storageKey", s.content_hash as "contentHash",
                  s.content_length::float8 as "contentLength"
                from error_tracking_symbol_sets s
                join jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb)
                  as w(project_id bigint, ref text)
                  on w.project_id = s.project_id and w.ref = s.ref
                where s.content_hash is not null
                limit ${wanted.length}
              `,
            })(),
      markUsed: markUsed(sql),
    }),
  ),
);
