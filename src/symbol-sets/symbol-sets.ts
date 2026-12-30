import { Context, Schema } from "effect";
import type { Effect, Option } from "effect";

import type { DatabaseFailure, QueryFailure } from "../db/failure.ts";

export const ExistingSet = Schema.Struct({
  id: Schema.String,
  ref: Schema.String,
  releaseId: Schema.NullOr(Schema.String),
  contentHash: Schema.NullOr(Schema.String),
  storageKey: Schema.String,
  pendingKey: Schema.NullOr(Schema.String),
});
export type ExistingSet = typeof ExistingSet.Type;

export const PendingUpload = Schema.Struct({
  storageKey: Schema.String,
  contentLength: Schema.NullOr(Schema.Finite),
});
export type PendingUpload = typeof PendingUpload.Type;

export const StoredSet = Schema.Struct({
  id: Schema.String,
  storageKey: Schema.String,
  pendingKey: Schema.NullOr(Schema.String),
});
export type StoredSet = typeof StoredSet.Type;

export const UploadedSet = Schema.Struct({
  projectId: Schema.Finite,
  ref: Schema.String,
  storageKey: Schema.String,
  contentHash: Schema.String,
  contentLength: Schema.NullOr(Schema.Finite),
});
export type UploadedSet = typeof UploadedSet.Type;

export const LONG_EXPIRED = "1970-01-01T00:00:00.000Z";

export interface Wanted {
  readonly project_id: number;
  readonly ref: string;
}

export interface IssuedUpload {
  readonly id: string;
  readonly ref: string;
  readonly releaseId: string | null;
  readonly storageKey: string;
  readonly contentLength: number | null;
  readonly tokenHash: string;
  readonly replacing: boolean;
}

export interface UploadPlan {
  readonly bound: readonly {
    readonly id: string;
    readonly releaseId: string;
  }[];
  readonly issued: readonly IssuedUpload[];
  readonly replaced: readonly string[];
}

export interface UploadStart {
  readonly projectId: number;
  readonly refs: readonly string[];
  readonly ttlSeconds: number;
}

export interface FinishedUpload {
  readonly projectId: number;
  readonly id: string;
  readonly storageKey: string;
  readonly pendingKey: string | null;
  readonly contentHash: string;
}

const LAST_USED_RESOLUTION_MS = 24 * 60 * 60 * 1000;

export const staleBefore = (now: number) => now - LAST_USED_RESOLUTION_MS;

type Answer<Value> = Effect.Effect<Value, QueryFailure>;

export class SymbolSets extends Context.Service<
  SymbolSets,
  {
    readonly existing: (
      projectId: number,
      refs: readonly string[],
    ) => Answer<readonly ExistingSet[]>;
    readonly start: <Plan extends UploadPlan, Failure, Requires>(
      start: UploadStart,
      plan: (
        existing: readonly ExistingSet[],
      ) => Effect.Effect<Plan, Failure, Requires>,
    ) => Effect.Effect<
      { readonly plan: Plan; readonly ids: ReadonlyMap<string, string> },
      Failure | DatabaseFailure,
      Requires
    >;
    readonly pending: (upload: {
      readonly projectId: number;
      readonly id: string;
      readonly tokenHash: string;
    }) => Answer<Option.Option<PendingUpload>>;
    readonly byIds: (
      projectId: number,
      ids: readonly string[],
    ) => Answer<readonly StoredSet[]>;
    readonly finish: (uploads: readonly FinishedUpload[]) => Answer<boolean>;
    readonly uploaded: (
      wanted: readonly Wanted[],
    ) => Answer<readonly UploadedSet[]>;
    readonly markUsed: (used: readonly Wanted[]) => Answer<void>;
  }
>()("openhawk/SymbolSets") {}
