import { PulseIcon, StackIcon } from "@phosphor-icons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Effect, Exit, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";
import { toast } from "sonner";

import { errorOf, load, read } from "@/client/api/atoms";
import type { Issue, IssueStatus } from "@/client/api/issues";
import {
  issueAtom,
  issueEventsAtom,
  sessionIdsOf,
  sessionsIn,
  setIssueStatus,
  watchableSessionsAtom,
} from "@/client/api/issues";
import { errorMessage } from "@/client/api/request";
import {
  dataOf,
  isUnsettled,
  useAction,
  useLastLoaded,
  useResult,
} from "@/client/api/use-result";
import { RangeSelect } from "@/client/components/EventRange";
import { eventColumns } from "@/client/components/issue-event-columns";
import { IssueMetadata } from "@/client/components/IssueMetadata";
import {
  Btn,
  CopyButton,
  PageFrame,
  PageHead,
  Panel,
  PanelHead,
  SectionMessage,
} from "@/client/components/optic";
import {
  GhostChips,
  GhostLine,
  GhostTitle,
  LoadingRows,
  QueryState,
} from "@/client/components/QueryState";
import { QuietIssue, UnreadIssue } from "@/client/components/QuietIssue";
import { PagedTable } from "@/client/components/table/PagedTable";
import { NO_SESSIONS } from "@/client/components/watch-column";
import type { EventRange } from "@/client/lib/event-range";
import {
  EVENT_RANGES,
  DEFAULT_ISSUE_RANGE,
  eventRangeParam,
  rangeText,
} from "@/client/lib/event-range";
import { deviceOf } from "@/client/lib/property-text";
import { withKeys } from "@/client/lib/react-keys";
import { pageParam, pagingOf } from "@/client/lib/search-params";
import type { ThrownException } from "@/client/lib/stack-trace";
import { exceptionsOf, stackText } from "@/client/lib/stack-trace";

const StackTrace = ({
  exceptions,
}: {
  readonly exceptions: readonly ThrownException[];
}) =>
  exceptions.length === 0 ? (
    <SectionMessage
      icon={StackIcon}
      title="The latest event has no stack trace"
      divider
    />
  ) : (
    <div className="oh-code" data-testid="stack-trace">
      <div
        className="oh-trace"
        role="region"
        aria-label="Stack trace"
        tabIndex={0}
      >
        {withKeys(exceptions, ({ type, value }) => `${type}: ${value}`).map(
          ({ key, item: exception }) => (
            <div key={key} className="oh-exception">
              <p className="oh-exception-head">
                <b>{exception.type}</b>
                {exception.value === "" ? "" : `: ${exception.value}`}
              </p>
              <ol className="oh-frames">
                {withKeys(
                  exception.frames,
                  ({ name, location }) => `${name} ${location}`,
                ).map(({ key: frameKey, item: frame }) => (
                  <li
                    key={frameKey}
                    className={cn(!frame.inApp && "oh-frame-vendor")}
                  >
                    <span className="oh-frame-name">{frame.name}</span>
                    <span className="oh-frame-at" title={frame.source}>
                      {frame.location}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ),
        )}
      </div>
      <CopyButton
        iconOnly
        value={stackText(exceptions)}
        label="Copy stack trace"
        successMessage="Copied the stack trace."
      />
    </div>
  );

const StatusActions = ({
  projectId,
  issue,
  range,
}: {
  readonly projectId: number;
  readonly issue: Issue;
  readonly range: EventRange;
}) => {
  const change = useAction(
    setIssueStatus({ projectId, issueId: issue.id, range }),
  );
  const mutate = (status: IssueStatus) => {
    void change.run({ status, issue }).then((exit) => {
      if (Exit.isFailure(exit)) {
        toast.error(errorMessage(errorOf(exit.cause)));
      }
    });
  };
  if (issue.status !== "active") {
    return (
      <Btn
        pending={change.pending}
        onClick={() => {
          mutate("active");
        }}
      >
        Reopen
      </Btn>
    );
  }
  return (
    <>
      <Btn
        disabled={change.pending}
        onClick={() => {
          mutate("suppressed");
        }}
      >
        Ignore
      </Btn>
      <Btn
        variant="primary"
        pending={change.pending}
        onClick={() => {
          mutate("resolved");
        }}
      >
        Resolve
      </Btn>
    </>
  );
};

const IssueSearch = Schema.Struct({ range: eventRangeParam, page: pageParam });

interface OfIssue {
  readonly projectId: number;
  readonly issueId: string;
}

const issueAtomsOf = (
  { projectId, issueId }: OfIssue,
  { range = DEFAULT_ISSUE_RANGE, page }: typeof IssueSearch.Type,
) => {
  const issue = { projectId, issueId, range };
  return {
    issue: issueAtom(issue),
    latest: issueEventsAtom({ ...issue, paging: pagingOf(1) }),
    events: issueEventsAtom({ ...issue, paging: pagingOf(page) }),
  };
};

const ErrorsCrumb = ({ projectId }: { readonly projectId: number }) => {
  const { range } = Route.useSearch();
  return (
    <Link
      to="/project/$projectId/errors"
      params={{ projectId }}
      search={{ range }}
      className="o-crumb-link"
    >
      Errors
    </Link>
  );
};

const GhostActions = () => <span className="h-(--o-h-md)" aria-hidden />;

const IssueLoading = () =>
  ["Stack trace", "Events"].map((title) => (
    <Panel key={title} open>
      <PanelHead title={title} />
      <LoadingRows />
    </Panel>
  ));

const IssuePending = () => {
  const { projectId } = Route.useParams();
  return (
    <PageFrame
      head={
        <PageHead
          parent={<ErrorsCrumb projectId={projectId} />}
          title={<GhostTitle />}
          description={<GhostLine />}
          meta={<GhostChips phoneRows={3} />}
          actions={<GhostActions />}
        />
      }
    >
      <IssueLoading />
    </PageFrame>
  );
};

const IssuePage = () => {
  const { projectId, issueId } = Route.useParams();
  const search = Route.useSearch();
  const paging = pagingOf(search.page);
  const range = search.range ?? DEFAULT_ISSUE_RANGE;
  const navigate = Route.useNavigate();
  const pickRange = (picked: EventRange) => {
    void navigate({
      search: {
        range: picked === DEFAULT_ISSUE_RANGE ? undefined : picked,
        page: undefined,
      },
    });
  };
  const atoms = issueAtomsOf({ projectId, issueId }, search);
  const counted = useLastLoaded(useResult(atoms.issue), issueId, range);
  const traced = useLastLoaded(useResult(atoms.latest), issueId, range);
  const issue = useResult(
    issueAtomsOf({ projectId, issueId }, { range: counted }).issue,
  );
  const latest = useResult(
    issueAtomsOf({ projectId, issueId }, { range: traced }).latest,
  );
  const events = useResult(atoms.events);
  const before = dataOf(latest)?.rows.length;
  const shown = dataOf(events)?.rows;
  const sessionIds = useMemo(
    () => sessionIdsOf(sessionsIn(shown ?? [])),
    [shown],
  );
  const recordings = useResult(
    watchableSessionsAtom({ projectId, sessionIds }),
  );
  const watchable = dataOf(recordings) ?? NO_SESSIONS;
  const found = dataOf(issue);
  const loading = isUnsettled(issue);
  const columns = useMemo(
    () => eventColumns(projectId, shown ?? [], watchable),
    [projectId, shown, watchable],
  );
  return (
    <PageFrame
      head={
        <PageHead
          parent={<ErrorsCrumb projectId={projectId} />}
          title={
            loading ? <GhostTitle /> : found && (found.name ?? "Unnamed issue")
          }
          description={loading ? <GhostLine /> : found?.description}
          meta={
            loading ? (
              <GhostChips phoneRows={3} />
            ) : (
              found && (
                <IssueMetadata
                  issue={found}
                  range={counted}
                  device={
                    AsyncResult.isInitial(latest.result)
                      ? undefined
                      : deviceOf(dataOf(latest)?.rows.at(0)?.properties ?? {})
                  }
                />
              )
            )
          }
          actions={
            loading ? (
              <GhostActions />
            ) : (
              found && (
                <StatusActions
                  projectId={projectId}
                  issue={found}
                  range={counted}
                />
              )
            )
          }
        />
      }
    >
      <QueryState
        query={issue}
        loading={<IssueLoading />}
        renderError={(error) => (
          <UnreadIssue
            error={error}
            range={range}
            onPick={pickRange}
            onRetry={issue.retry}
          />
        )}
      >
        {({ impact: { occurrences = 0 }, last_seen: lastSeen }) => (
          <>
            <Panel open>
              <PanelHead title="Stack trace" />
              <QueryState query={latest}>
                {({ rows }) => (
                  <StackTrace
                    exceptions={exceptionsOf(rows.at(0)?.properties ?? {})}
                  />
                )}
              </QueryState>
            </Panel>
            <Panel open className="o-results">
              <PanelHead
                title={
                  occurrences === 0 && counted === range
                    ? "Latest events"
                    : "Events"
                }
                actions={
                  <RangeSelect
                    range={range}
                    ranges={EVENT_RANGES}
                    align="end"
                    onPick={pickRange}
                  />
                }
              />
              {occurrences > 0 || counted !== range ? null : (
                <QuietIssue
                  lastSeen={lastSeen}
                  range={range}
                  onPick={pickRange}
                />
              )}
              <PagedTable
                label="Events"
                query={events}
                columns={columns}
                rowId={(event) => event.uuid}
                paging={paging}
                ghostRows={before === 0 ? undefined : before}
                empty={
                  <SectionMessage
                    icon={PulseIcon}
                    title={`No events in ${rangeText(range)}`}
                    divider
                  />
                }
              />
            </Panel>
          </>
        )}
      </QueryState>
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/errors/$issueId")({
  validateSearch: Schema.toStandardSchemaV1(IssueSearch),
  loaderDeps: ({ search: { range, page } }) => ({ range, page }),
  ssr: false,
  loader: ({ context, cause, params, deps }) => {
    const atoms = issueAtomsOf(params, deps);
    return load(context, cause, {
      critical: read(atoms.issue),
      deferred: Effect.all(
        [
          read(atoms.latest),
          Effect.flatMap(read(atoms.events), ({ rows }) =>
            read(
              watchableSessionsAtom({
                projectId: params.projectId,
                sessionIds: sessionIdsOf(sessionsIn(rows)),
              }),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      ),
    });
  },
  pendingComponent: IssuePending,
  component: IssuePage,
});
