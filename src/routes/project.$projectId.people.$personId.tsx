import { PlayCircleIcon, PulseIcon } from "@phosphor-icons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { useMemo } from "react";

import type { RecentEvent, Recording } from "@/client/api/activity";
import {
  isUuid,
  personEventsAtom,
  personRecordingsAtom,
} from "@/client/api/activity";
import { load, read } from "@/client/api/atoms";
import { sessionIdsOf, watchableSessionsAtom } from "@/client/api/issues";
import { identityOf, lastSeenOf, personAtom } from "@/client/api/persons";
import type { Query } from "@/client/api/use-result";
import {
  LOADING,
  dataOf,
  isUnsettled,
  useResult,
} from "@/client/api/use-result";
import { RangeSelect } from "@/client/components/EventRange";
import {
  NavSeg,
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";
import { personEventColumns } from "@/client/components/person-event-columns";
import { PersonMetadata } from "@/client/components/PersonMetadata";
import { Properties } from "@/client/components/Properties";
import {
  GhostChips,
  GhostTitle,
  LoadingRows,
  QueryError,
  QueryState,
} from "@/client/components/QueryState";
import { recordingColumns } from "@/client/components/RecordingTable";
import { PagedTable } from "@/client/components/table/PagedTable";
import { NO_SESSIONS } from "@/client/components/watch-column";
import type { EventRange } from "@/client/lib/event-range";
import {
  EVENT_RANGES,
  eventRangeParam,
  rangeText,
  shortestRangeWith,
} from "@/client/lib/event-range";
import { shortAddresses } from "@/client/lib/page-address";
import type { PageOf } from "@/client/lib/search-params";
import { optionalParam, pageParam, pagingOf } from "@/client/lib/search-params";

const TABS = ["events", "recordings", "properties"] as const;

const TAB_LABELS = {
  events: "Events",
  recordings: "Recordings",
  properties: "Properties",
} as const;

const PersonSearch = Schema.Struct({
  tab: optionalParam(Schema.Literals(TABS)),
  range: eventRangeParam,
  events: pageParam,
  recordings: pageParam,
});

const PeopleCrumb = ({ projectId }: { readonly projectId: number }) => (
  <Link
    to="/project/$projectId/people"
    params={{ projectId }}
    className="o-crumb-link"
  >
    People
  </Link>
);

type ActivitySearch = typeof PersonSearch.Type;

interface Visitor {
  readonly uuid: string;
  readonly created_at: string;
  readonly last_seen_at: string | null;
}

const rangeOf = (person: Visitor, search: ActivitySearch): EventRange =>
  search.range ?? shortestRangeWith(lastSeenOf(person));

const activityOf = (
  projectId: number,
  uuid: string,
  range: EventRange,
  search: ActivitySearch,
) => ({
  events: personEventsAtom({
    projectId,
    personId: uuid,
    range,
    paging: pagingOf(search.events),
  }),
  recordings: personRecordingsAtom({
    projectId,
    personId: uuid,
    paging: pagingOf(search.recordings),
  }),
});

const readActivity = (
  projectId: number,
  uuid: string,
  range: EventRange,
  search: ActivitySearch,
) => {
  const { events, recordings } = activityOf(projectId, uuid, range, search);
  return Effect.all(
    [
      Effect.flatMap(read(events), ({ rows }) =>
        read(
          watchableSessionsAtom({ projectId, sessionIds: sessionsOf(rows) }),
        ),
      ),
      read(recordings),
    ],
    { concurrency: "unbounded" },
  );
};

const sessionsOf = (rows: readonly RecentEvent[]) =>
  sessionIdsOf(rows.map(({ session_id: session }) => session));

const NO_ADDRESSES: readonly (string | null)[] = [];

const EventsPanel = ({
  projectId,
  events,
  range,
}: {
  readonly projectId: number;
  readonly events: Query<PageOf<RecentEvent>>;
  readonly range: EventRange | undefined;
}) => {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const paging = pagingOf(search.events);
  const rows = dataOf(events)?.rows;
  const sessionIds = useMemo(() => sessionsOf(rows ?? []), [rows]);
  const watchable =
    dataOf(useResult(watchableSessionsAtom({ projectId, sessionIds }))) ??
    NO_SESSIONS;
  const columns = useMemo(
    () =>
      personEventColumns(
        projectId,
        watchable,
        shortAddresses(rows?.map(({ url }) => url) ?? NO_ADDRESSES),
      ),
    [projectId, rows, watchable],
  );
  return (
    <>
      <div className="min-h-8">
        {range === undefined ? null : (
          <RangeSelect
            range={range}
            ranges={EVENT_RANGES}
            onPick={(picked) => {
              void navigate({
                search: (previous) => ({
                  ...previous,
                  range: picked,
                  events: undefined,
                }),
              });
            }}
          />
        )}
      </div>
      <Panel open className="o-results">
        <PagedTable
          label="Events"
          query={events}
          columns={columns}
          rowId={(event) => `${event.uuid}-${event.event}`}
          paging={paging}
          pageParam="events"
          ghostRows={paging.size}
          empty={
            <SectionMessage
              icon={PulseIcon}
              title={
                range === undefined || range === "all"
                  ? "No events yet"
                  : `No events in ${rangeText(range)}`
              }
              divider
            />
          }
        />
      </Panel>
    </>
  );
};

const RecordingsPanel = ({
  projectId,
  recordings,
}: {
  readonly projectId: number;
  readonly recordings: Query<PageOf<Recording>>;
}) => {
  const search = Route.useSearch();
  const paging = pagingOf(search.recordings);
  const rows = dataOf(recordings)?.rows;
  const columns = useMemo(
    () =>
      recordingColumns(
        projectId,
        shortAddresses(rows?.map(({ start_url }) => start_url) ?? NO_ADDRESSES),
      ),
    [projectId, rows],
  );
  return (
    <Panel open className="o-results">
      <PagedTable
        label="Recordings"
        query={recordings}
        columns={columns}
        rowId={(recording) => recording.session_id}
        paging={paging}
        pageParam="recordings"
        ghostRows={paging.size}
        empty={
          <SectionMessage
            icon={PlayCircleIcon}
            title="No recordings of this person"
            divider
          />
        }
      />
    </Panel>
  );
};

const PersonTabs = () => {
  const { tab = "events" } = Route.useSearch();
  return (
    <div>
      <NavSeg label="Person" active={tab}>
        {TABS.map((each) => (
          <Link
            key={each}
            from={Route.fullPath}
            to="."
            replace
            search={(previous) => ({
              ...previous,
              tab: each === "events" ? undefined : each,
            })}
            activeOptions={{ exact: true }}
            data-value={each}
          >
            {TAB_LABELS[each]}
          </Link>
        ))}
      </NavSeg>
    </div>
  );
};

const PersonPanels = ({
  projectId,
  person,
}: {
  readonly projectId: number;
  readonly person: Visitor & {
    readonly distinct_ids: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}) => {
  const search = Route.useSearch();
  const range = rangeOf(person, search);
  const atoms = activityOf(projectId, person.uuid, range, search);
  const events = useResult(atoms.events);
  const recordings = useResult(atoms.recordings);
  const tab = search.tab ?? "events";
  return (
    <>
      <PersonTabs />
      {tab === "events" ? (
        <EventsPanel projectId={projectId} events={events} range={range} />
      ) : null}
      {tab === "recordings" ? (
        <RecordingsPanel projectId={projectId} recordings={recordings} />
      ) : null}
      {tab === "properties" ? (
        <Properties
          properties={person.properties}
          distinctIds={person.distinct_ids}
        />
      ) : null}
    </>
  );
};

const PersonLoading = ({ projectId }: { readonly projectId: number }) => {
  const { tab = "events" } = Route.useSearch();
  return (
    <>
      <PersonTabs />
      {tab === "events" ? (
        <EventsPanel projectId={projectId} events={LOADING} range={undefined} />
      ) : null}
      {tab === "recordings" ? (
        <RecordingsPanel projectId={projectId} recordings={LOADING} />
      ) : null}
      {tab === "properties" ? (
        <Panel open>
          <LoadingRows />
        </Panel>
      ) : null}
    </>
  );
};

const PersonPage = () => {
  const { projectId, personId } = Route.useParams();
  const person = useResult(personAtom({ projectId, personId }));
  const found = dataOf(person);
  const loading = isUnsettled(person);
  return (
    <PageFrame
      head={
        <PageHead
          parent={<PeopleCrumb projectId={projectId} />}
          title={loading ? <GhostTitle /> : found && identityOf(found).title}
          meta={
            loading ? (
              <GhostChips phoneRows={2} />
            ) : (
              found && <PersonMetadata person={found} />
            )
          }
        />
      }
    >
      <QueryState
        query={person}
        loading={<PersonLoading projectId={projectId} />}
        renderError={(error) => (
          <Panel open>
            <QueryError error={error} onRetry={person.retry} />
          </Panel>
        )}
      >
        {(detail) => <PersonPanels projectId={projectId} person={detail} />}
      </QueryState>
    </PageFrame>
  );
};

const PersonPending = () => {
  const { projectId } = Route.useParams();
  return (
    <PageFrame
      head={
        <PageHead
          parent={<PeopleCrumb projectId={projectId} />}
          title={<GhostTitle />}
          meta={<GhostChips phoneRows={2} />}
        />
      }
    >
      <PersonLoading projectId={projectId} />
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/people/$personId")({
  validateSearch: Schema.toStandardSchemaV1(PersonSearch),
  loaderDeps: ({ search: { range, events, recordings } }) => ({
    range,
    events,
    recordings,
  }),
  ssr: false,
  loader: ({ context, cause, params: { projectId, personId }, deps }) => {
    const person = read(personAtom({ projectId, personId }));
    return load(context, cause, {
      critical: person,
      deferred:
        deps.range !== undefined && isUuid(personId)
          ? readActivity(projectId, personId, deps.range, deps)
          : Effect.flatMap(person, (found) =>
              readActivity(projectId, found.uuid, rangeOf(found, deps), deps),
            ),
    });
  },
  pendingComponent: PersonPending,
  component: PersonPage,
});
