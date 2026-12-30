import { useAtomSet } from "@effect/atom-react";
import { CheckCircleIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { Option, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useMemo, useRef } from "react";

import { invalidate, load, pollWhile, read } from "@/client/api/atoms";
import { FIRST_RUN_POLL_MS } from "@/client/api/first-run";
import type { ListedIssue } from "@/client/api/issues";
import {
  ISSUE_STATUSES,
  issueExistsAtom,
  issueKeys,
  issuesAtom,
  ORDER_DIRECTIONS,
  SORTED_BY,
} from "@/client/api/issues";
import type { Query } from "@/client/api/use-result";
import { dataOf, LOADING, useResult } from "@/client/api/use-result";
import { RangeSelect, ShowRange } from "@/client/components/EventRange";
import { FinishSetup, useNeedsSetup } from "@/client/components/FinishSetup";
import { WaitingForFirstException } from "@/client/components/FirstException";
import {
  IssueStatusBadge,
  SeverityLevel,
  STATUS_LABELS,
} from "@/client/components/IssueStatusBadge";
import { RelativeTime } from "@/client/components/Metadata";
import {
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
  Seg,
} from "@/client/components/optic";
import { SearchBand } from "@/client/components/SearchBand";
import { PagedTable } from "@/client/components/table/PagedTable";
import { RowTitle } from "@/client/components/table/RowTitle";
import type { EventRange } from "@/client/lib/event-range";
import {
  EVENT_RANGES,
  DEFAULT_ISSUE_RANGE,
  eventRangeParam,
  nextRange,
  rangeText,
} from "@/client/lib/event-range";
import type { Intent } from "@/client/lib/preload-intent";
import { usePreloadIntentOf } from "@/client/lib/preload-intent";
import type { PageOf } from "@/client/lib/search-params";
import {
  optionalParam,
  pageParam,
  pagingOf,
  sizeParam,
  textOrNone,
  textParam,
} from "@/client/lib/search-params";

const FILTER_VALUES = [...ISSUE_STATUSES, "all"] as const;
type Filter = (typeof FILTER_VALUES)[number];

const FILTERS: readonly { value: Filter; label: string }[] = [
  ...ISSUE_STATUSES.map((status) => ({
    value: status,
    label: STATUS_LABELS[status],
  })),
  { value: "all", label: "All" },
];

const ErrorsSearch = Schema.Struct({
  q: textParam,
  status: optionalParam(Schema.Literals(FILTER_VALUES)),
  range: eventRangeParam,
  orderBy: optionalParam(Schema.Literals(SORTED_BY)),
  orderDirection: optionalParam(Schema.Literals(ORDER_DIRECTIONS)),
  page: pageParam,
  size: sizeParam,
});

const rangeOrNone = (range: EventRange) =>
  range === DEFAULT_ISSUE_RANGE ? undefined : range;

const statusColumn: ColumnDef<ListedIssue> = {
  id: "status",
  header: "Status",
  meta: { width: "112px" },
  cell: ({ row: { original } }) => (
    <IssueStatusBadge status={original.status} />
  ),
};

const issueColumns = (
  projectId: number,
  filter: Filter,
  range: EventRange,
): ColumnDef<ListedIssue>[] => [
  {
    id: "issue",
    header: "Issue",
    meta: { width: "minmax(240px, 1fr)" },
    cell: ({ row: { original } }) => (
      <Link
        to="/project/$projectId/errors/$issueId"
        params={{ projectId, issueId: original.id }}
        search={{ range: rangeOrNone(range) }}
        className="oh-row-link"
      >
        <RowTitle
          title={original.name ?? "Unnamed issue"}
          subtitle={original.description}
        />
      </Link>
    ),
  },
  ...(filter === "all" ? [statusColumn] : []),
  {
    id: "severity",
    header: "Severity",
    meta: { width: "112px" },
    cell: ({ row: { original } }) => (
      <SeverityLevel severity={original.severity} />
    ),
  },
  {
    id: "occurrences",
    accessorFn: ({ aggregations }) => aggregations.occurrences,
    header: "Events",
    meta: { width: "96px", align: "end" },
    cell: ({ row: { original } }) => (
      <>
        {original.aggregations.occurrences.toLocaleString()}
        <span className="oh-inline-unit">
          {original.aggregations.occurrences === 1 ? " event" : " events"}
        </span>
      </>
    ),
  },
  {
    accessorKey: "last_seen",
    header: "Last seen",
    meta: { width: "128px", align: "end" },
    cell: ({ row: { original } }) => <RelativeTime iso={original.last_seen} />,
  },
];

const EMPTY_HINTS = {
  active: "Select All to review resolved and ignored issues.",
  resolved:
    "Choose Resolve on an active issue to move it here. It becomes active again if the error comes back.",
  suppressed:
    "Choose Ignore on an active issue to move it here. It stays ignored if the error comes back.",
  all: undefined,
} as const;

const withRange =
  (picked: EventRange) =>
  (previous: typeof ErrorsSearch.Type): typeof ErrorsSearch.Type => ({
    ...previous,
    range: rangeOrNone(picked),
    page: undefined,
  });

const sortingOf = ({
  orderBy = "last_seen",
  orderDirection = "DESC",
}: typeof ErrorsSearch.Type): SortingState => [
  { id: orderBy, desc: orderDirection === "DESC" },
];

const withSorting =
  ([picked]: SortingState) =>
  (previous: typeof ErrorsSearch.Type): typeof ErrorsSearch.Type => ({
    ...previous,
    orderBy: picked?.id === "occurrences" ? "occurrences" : undefined,
    orderDirection: picked?.desc === false ? "ASC" : undefined,
    page: undefined,
  });

const EmptyIssues = ({
  filter,
  range,
}: {
  readonly filter: Filter;
  readonly range: EventRange;
}) => {
  const navigate = Route.useNavigate();
  const longer = nextRange(range);
  const status =
    filter === "all" ? "" : `${STATUS_LABELS[filter].toLowerCase()} `;
  return (
    <SectionMessage
      icon={CheckCircleIcon}
      title={
        longer === undefined
          ? `No ${status}issues`
          : `No ${status}issues in ${rangeText(range)}`
      }
      actions={
        longer === undefined ? null : (
          <ShowRange
            range={longer}
            onPick={(picked) => {
              void navigate({ search: withRange(picked) });
            }}
          />
        )
      }
    >
      {EMPTY_HINTS[filter]}
    </SectionMessage>
  );
};

const pollExists = Atom.family((projectId: number) =>
  pollWhile(
    issueExistsAtom(projectId),
    FIRST_RUN_POLL_MS,
    (result) =>
      !Option.exists(AsyncResult.value(result), ({ exists }) => exists),
  ),
);

const useAwaitingException = (projectId: number) => {
  const refresh = useAtomSet(invalidate);
  const exists = dataOf(useResult(pollExists(projectId)))?.exists;
  const waited = useRef(false);
  useEffect(() => {
    if (exists === false) {
      waited.current = true;
    } else if (exists === true && waited.current) {
      waited.current = false;
      refresh([issueKeys.lists(projectId)]);
    }
  }, [exists, projectId, refresh]);
  return exists;
};

const issuesOf = (projectId: number, search: typeof ErrorsSearch.Type) =>
  issuesAtom({
    projectId,
    status: search.status ?? "active",
    range: search.range ?? DEFAULT_ISSUE_RANGE,
    q: search.q ?? "",
    orderBy: search.orderBy ?? "last_seen",
    orderDirection: search.orderDirection ?? "DESC",
    paging: pagingOf(search.page, search.size),
  });

const withStatus =
  (picked: Filter) =>
  (previous: typeof ErrorsSearch.Type): typeof ErrorsSearch.Type => ({
    ...previous,
    status: picked === "active" ? undefined : picked,
    page: undefined,
  });

const IssueFilters = ({
  pending = false,
  intent,
}: {
  readonly pending?: boolean;
  readonly intent?: (value: Filter) => Intent;
}) => {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <SearchBand
        value={search.q ?? ""}
        pending={pending}
        label="Errors"
        placeholder="Search by error, message or file"
        onCommit={(next) => {
          void navigate({
            search: (previous) => ({
              ...previous,
              q: textOrNone(next),
              page: undefined,
            }),
            replace: true,
          });
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Seg
          options={FILTERS}
          value={search.status ?? "active"}
          label="Status"
          {...(intent === undefined ? {} : { intent })}
          onChange={(picked) => {
            void navigate({ search: withStatus(picked) });
          }}
        />
        <RangeSelect
          ranges={EVENT_RANGES}
          range={search.range ?? DEFAULT_ISSUE_RANGE}
          onPick={(picked) => {
            void navigate({ search: withRange(picked) });
          }}
        />
      </div>
    </div>
  );
};

const IssuesPanel = ({
  issues,
}: {
  readonly issues: Query<PageOf<ListedIssue>>;
}) => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const filter: Filter = search.status ?? "active";
  const range = search.range ?? DEFAULT_ISSUE_RANGE;
  const columns = useMemo(
    () => issueColumns(projectId, filter, range),
    [projectId, filter, range],
  );
  return (
    <Panel open className="o-results">
      <PagedTable
        label="Issues"
        query={issues}
        columns={columns}
        rowId={(issue) => issue.id}
        paging={pagingOf(search.page, search.size)}
        sorting={{
          state: sortingOf(search),
          onChange: (picked) => {
            void navigate({ search: withSorting(picked) });
          },
        }}
        sizeParam="size"
        tall
        empty={
          search.q === undefined ? (
            <EmptyIssues filter={filter} range={range} />
          ) : (
            <SectionMessage icon={MagnifyingGlassIcon} title="No matches">
              Try another search, status or time range.
            </SectionMessage>
          )
        }
      />
    </Panel>
  );
};

const ErrorsPending = () => (
  <PageFrame head={<PageHead title="Errors" />} band={<IssueFilters pending />}>
    <IssuesPanel issues={LOADING} />
  </PageFrame>
);

const noRows = (issues: Query<PageOf<ListedIssue>>) =>
  dataOf(issues)?.rows.length === 0;

const Errors = () => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const intent = usePreloadIntentOf(async (router, picked: Filter) =>
    router.preloadRoute({
      from: Route.fullPath,
      to: ".",
      search: withStatus(picked),
    }),
  );
  const issues = useResult(issuesOf(projectId, search));
  const needsSetup = useNeedsSetup(projectId);
  const exists = useAwaitingException(projectId);
  const waiting = exists === false;
  const none = waiting || (exists === undefined && noRows(issues));
  if (none && needsSetup === undefined) {
    return <ErrorsPending />;
  }
  if (none && needsSetup === true) {
    return <FinishSetup projectId={projectId} page="Errors" />;
  }
  return (
    <PageFrame
      head={<PageHead title="Errors" />}
      band={waiting ? null : <IssueFilters intent={intent} />}
    >
      {waiting ? (
        <Panel open>
          <WaitingForFirstException projectId={projectId} />
        </Panel>
      ) : (
        <IssuesPanel issues={issues} />
      )}
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/errors/")({
  validateSearch: Schema.toStandardSchemaV1(ErrorsSearch),
  loaderDeps: ({
    search: { q, status, range, orderBy, orderDirection, page, size },
  }) => ({
    q,
    status,
    range,
    orderBy,
    orderDirection,
    page,
    size,
  }),
  ssr: false,
  loader: ({ context, cause, params: { projectId }, deps }) =>
    load(context, cause, {
      critical: read(issuesOf(projectId, deps)),
      deferred: read(issueExistsAtom(projectId)),
    }),
  pendingComponent: ErrorsPending,
  component: Errors,
});
