import { MagnifyingGlassIcon, UsersIcon } from "@phosphor-icons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import { Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { useMemo } from "react";

import type { Result } from "@/client/api/atoms";
import { load, nothing, pollWhile, read } from "@/client/api/atoms";
import { FIRST_EVENT_POLL_MS } from "@/client/api/first-run";
import type { Person } from "@/client/api/persons";
import { identityOf, lastSeenOf, personsAtom } from "@/client/api/persons";
import { isTimedOut } from "@/client/api/request";
import { LOADING, useResult } from "@/client/api/use-result";
import { FinishSetup, useNeedsSetup } from "@/client/components/FinishSetup";
import { RelativeTime } from "@/client/components/Metadata";
import {
  Btn,
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";
import { SearchBand } from "@/client/components/SearchBand";
import { PagedTable } from "@/client/components/table/PagedTable";
import { RowTitle } from "@/client/components/table/RowTitle";
import type { PageOf } from "@/client/lib/search-params";
import {
  flagParam,
  pageParam,
  pagingOf,
  sizeParam,
  textOrNone,
  textParam,
} from "@/client/lib/search-params";

const PeopleSearch = Schema.Struct({
  q: textParam,
  exact: flagParam,
  page: pageParam,
  size: sizeParam,
});

const subtitleOf = (person: Person): ReactNode => {
  const { title, alias, anonymous } = identityOf(person);
  if (anonymous) {
    return null;
  }
  return [alias, ...person.distinct_ids].find(
    (each) => each !== "" && each !== title,
  );
};

const timeColumn = (
  id: string,
  header: string,
  at: (person: Person) => string,
): ColumnDef<Person> => ({
  id,
  header,
  meta: {
    width: "128px",
    align: "end",
  },
  cell: ({ row: { original } }) => <RelativeTime iso={at(original)} />,
});

const peopleColumns = (projectId: number): ColumnDef<Person>[] => [
  {
    id: "person",
    header: "Person",
    meta: { width: "minmax(240px, 1fr)" },
    cell: ({ row: { original } }) => (
      <Link
        to="/project/$projectId/people/$personId"
        params={{ projectId, personId: original.id }}
        className="oh-row-link"
      >
        <RowTitle
          title={identityOf(original).title}
          subtitle={subtitleOf(original)}
        />
      </Link>
    ),
  },
  timeColumn("last-seen", "Last seen", lastSeenOf),
  timeColumn("first-seen", "First seen", (person) => person.created_at),
];

const peopleOf = (projectId: number, search: typeof PeopleSearch.Type) =>
  personsAtom({
    projectId,
    search: search.q ?? "",
    exact: search.exact === true,
    paging: pagingOf(search.page, search.size),
  });

const noPeople = (result: Result<PageOf<Person>>) =>
  Option.exists(
    AsyncResult.value(result),
    ({ rows, next }) => rows.length === 0 && next === null,
  );

const SEARCH_PLACEHOLDER = "Search by email, name or distinct ID";

const PeopleSearchBand = ({
  q,
  pending = false,
}: {
  readonly q: string;
  readonly pending?: boolean;
}) => {
  const navigate = Route.useNavigate();
  return (
    <SearchBand
      value={q}
      pending={pending}
      label="People"
      placeholder={SEARCH_PLACEHOLDER}
      onCommit={(next) => {
        void navigate({
          search: (previous) => ({
            ...previous,
            q: textOrNone(next),
            exact: undefined,
            page: undefined,
          }),
          replace: true,
        });
      }}
    />
  );
};

const TooManyToSearch = () => {
  const navigate = Route.useNavigate();
  return (
    <SectionMessage
      icon={UsersIcon}
      tone="warn"
      title="Too many people to search them all"
      actions={
        <Btn
          size="sm"
          onClick={() => {
            void navigate({
              search: (previous) => ({
                ...previous,
                exact: true,
                page: undefined,
              }),
            });
          }}
        >
          Find this exact distinct ID
        </Btn>
      }
    >
      The search ran out of time, so there may be matches that weren’t found.
      Look for one person by their full distinct ID instead.
    </SectionMessage>
  );
};

const NoMatches = ({ exact }: { readonly exact: boolean }) => (
  <SectionMessage icon={MagnifyingGlassIcon} title="No matches">
    {exact
      ? "Nobody in this project has exactly this distinct ID. Check the spelling, including capital letters."
      : "Try another email, name or distinct ID."}
  </SectionMessage>
);

const PeoplePending = () => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const columns = useMemo(() => peopleColumns(projectId), [projectId]);
  return (
    <PageFrame
      head={<PageHead title="People" />}
      band={<PeopleSearchBand q={search.q ?? ""} pending />}
    >
      <Panel open className="o-results">
        <PagedTable
          label="People"
          query={LOADING}
          columns={columns}
          rowId={(person) => person.id}
          paging={pagingOf(search.page, search.size)}
          sizeParam="size"
          tall
          empty={null}
        />
      </Panel>
    </PageFrame>
  );
};

const People = () => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const q = search.q ?? "";
  const paging = pagingOf(search.page, search.size);
  const everyone = q === "" && paging.page === 1;
  const people = useResult(
    useMemo(
      () =>
        pollWhile(
          peopleOf(projectId, search),
          FIRST_EVENT_POLL_MS,
          (result) => everyone && noPeople(result),
        ),
      [projectId, search, everyone],
    ),
  );
  const columns = useMemo(() => peopleColumns(projectId), [projectId]);
  const needsSetup = useNeedsSetup(projectId);
  const noPeopleYet = everyone && noPeople(people.result);
  if (noPeopleYet && needsSetup === undefined) {
    return <PeoplePending />;
  }
  if (noPeopleYet && needsSetup === true) {
    return <FinishSetup projectId={projectId} page="People" />;
  }
  return (
    <PageFrame
      head={<PageHead title="People" />}
      band={noPeopleYet ? null : <PeopleSearchBand q={q} />}
    >
      <Panel open className="o-results">
        {noPeopleYet ? (
          <SectionMessage icon={UsersIcon} title="No people yet" size="page">
            Call <code>posthog.identify</code> to create a person. By default,
            anonymous events alone don&apos;t create one.
          </SectionMessage>
        ) : (
          <PagedTable
            label="People"
            query={people}
            columns={columns}
            rowId={(person) => person.id}
            paging={paging}
            sizeParam="size"
            tall
            empty={<NoMatches exact={search.exact === true} />}
            renderError={(error) =>
              isTimedOut(error) && q !== "" && search.exact !== true ? (
                <TooManyToSearch />
              ) : undefined
            }
          />
        )}
      </Panel>
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/people/")({
  validateSearch: Schema.toStandardSchemaV1(PeopleSearch),
  loaderDeps: ({ search: { q, exact, page, size } }) => ({
    q,
    exact,
    page,
    size,
  }),
  ssr: false,
  loader: ({ context, cause, params: { projectId }, deps }) =>
    load(context, cause, {
      critical: Effect.catchIf(
        read(peopleOf(projectId, deps)),
        isTimedOut,
        () => Effect.void,
      ),
      deferred: nothing,
    }),
  pendingComponent: PeoplePending,
  component: People,
});
