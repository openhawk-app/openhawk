import { FilmSlateIcon, TimerIcon, UserIcon } from "@phosphor-icons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { useMemo, useState } from "react";

import { load, read } from "@/client/api/atoms";
import { nameOf } from "@/client/api/persons";
import {
  activityAtom,
  activityIssuesAtom,
  tabAt,
} from "@/client/api/recording-activity";
import type { RecordingWindow } from "@/client/api/recordings";
import { recordingAtom, snapshotsAtom } from "@/client/api/recordings";
import { dataOf, isUnsettled, useResult } from "@/client/api/use-result";
import { MetaChip, TimeChip } from "@/client/components/Metadata";
import {
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";
import { PersonLink } from "@/client/components/PersonLink";
import {
  GhostChips,
  GhostTitle,
  PagePending,
  QueryState,
} from "@/client/components/QueryState";
import {
  RecordingPlayer,
  replayModule,
} from "@/client/components/RecordingPlayer";
import { duration, recordingTitle } from "@/client/components/RecordingTable";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/client/components/ui/select";
import { textParam } from "@/client/lib/search-params";
import type { Recording } from "@/server/api/api-schemas";
import { sessionIdOf } from "@/shared/session-ids";

const RecordingSearch = Schema.Struct({ event: textParam });

const Windows = ({
  projectId,
  sessionId,
  windows,
}: {
  readonly projectId: number;
  readonly sessionId: string;
  readonly windows: readonly RecordingWindow[];
}) => {
  const { event } = Route.useSearch();
  const activity = dataOf(useResult(activityAtom({ projectId, sessionId })));
  const asked = useMemo(
    () =>
      activity === undefined || event === undefined
        ? 0
        : tabAt(windows, activity, event),
    [windows, activity, event],
  );
  const [chosen, setPicked] = useState<number>();
  const picked = chosen ?? asked;
  const current = windows[picked] ?? windows[0];
  if (current === undefined) {
    return (
      <SectionMessage icon={FilmSlateIcon} title="Nothing to play">
        This recording has no full snapshot of a page yet.
      </SectionMessage>
    );
  }
  return (
    <div className="flex flex-col min-[521px]:min-h-[max(24rem,100dvh-8.5rem)] min-[1200px]:h-[calc(100dvh-8.5rem)]">
      <RecordingPlayer
        key={current.id}
        projectId={projectId}
        sessionId={sessionId}
        windows={windows}
        tab={current}
        openAt={event}
        picker={
          windows.length > 1 ? (
            <Select
              value={String(picked)}
              onValueChange={(value) => {
                setPicked(Number(value));
              }}
            >
              <SelectTrigger size="sm" aria-label="Tab" className="text-xs">
                <SelectValue>
                  {`Tab ${picked + 1} of ${windows.length}`}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                {windows.map((each, index) => (
                  <SelectItem key={each.id} value={String(index)}>
                    {`Tab ${index + 1}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null
        }
      />
    </div>
  );
};

const Snapshots = ({
  projectId,
  sessionId,
}: {
  readonly projectId: number;
  readonly sessionId: string;
}) => (
  <QueryState query={useResult(snapshotsAtom({ projectId, sessionId }))}>
    {(windows) => (
      <Windows projectId={projectId} sessionId={sessionId} windows={windows} />
    )}
  </QueryState>
);

const Person = ({
  projectId,
  person,
  distinctId,
}: {
  readonly projectId: number;
  readonly person: (typeof Recording.Type)["person"];
  readonly distinctId: string;
}) => {
  const name = nameOf(person) ?? distinctId;
  const stored = person?.id ?? null;
  return person === undefined || stored === null ? (
    <MetaChip>
      <UserIcon aria-hidden />
      {name}
    </MetaChip>
  ) : (
    <PersonLink projectId={projectId} personId={person.uuid} name={name} />
  );
};

const RecordingPage = () => {
  const { projectId, sessionId: asked } = Route.useParams();
  const sessionId = sessionIdOf(asked);
  const recording = useResult(recordingAtom({ projectId, sessionId }));
  const meta = dataOf(recording);
  const loading = isUnsettled(recording);
  return (
    <PageFrame
      head={
        <PageHead
          parent={
            <Link
              to="/project/$projectId/recordings"
              params={{ projectId }}
              className="o-crumb-link"
            >
              Recordings
            </Link>
          }
          title={
            loading ? <GhostTitle /> : meta && recordingTitle(meta.start_url)
          }
          meta={
            loading ? (
              <GhostChips />
            ) : (
              meta && (
                <>
                  {meta.distinct_id === null ? null : (
                    <Person
                      projectId={projectId}
                      person={meta.person}
                      distinctId={meta.distinct_id}
                    />
                  )}
                  {meta.start_time === null || meta.end_time === null ? null : (
                    <MetaChip>
                      <TimerIcon aria-hidden />
                      {duration(meta.start_time, meta.end_time)}
                    </MetaChip>
                  )}
                  {meta.start_time === null ? null : (
                    <TimeChip label="Started" iso={meta.start_time} />
                  )}
                </>
              )
            )
          }
        />
      }
    >
      <QueryState query={recording}>
        {() => (
          <Panel className="overflow-hidden border border-(--o-slab-edge) shadow-[calc(var(--lx)*-2px)_calc(var(--ly)*-4px)_12px_-4px_var(--o-slab-shade)]!">
            <Snapshots projectId={projectId} sessionId={sessionId} />
          </Panel>
        )}
      </QueryState>
    </PageFrame>
  );
};

export const Route = createFileRoute(
  "/project/$projectId/recordings/$sessionId",
)({
  validateSearch: Schema.toStandardSchemaV1(RecordingSearch),
  ssr: false,
  loader: ({ context, cause, params }) => {
    const recording = { ...params, sessionId: sessionIdOf(params.sessionId) };
    return load(context, cause, {
      critical: read(recordingAtom(recording)),
      deferred: Effect.all(
        [
          read(snapshotsAtom(recording)),
          Effect.tryPromise(replayModule),
          Effect.ignore(
            cause === "preload"
              ? read(activityAtom(recording))
              : read(activityIssuesAtom(recording)),
          ),
        ],
        { concurrency: "unbounded" },
      ),
    });
  },
  pendingComponent: () => (
    <PagePending title="" parent="Recordings" meta={<GhostChips />} />
  ),
  component: RecordingPage,
});
