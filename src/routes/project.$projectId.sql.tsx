import {
  DatabaseIcon,
  PlayIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import { Duration, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useMemo, useState } from "react";

import { errorOf, idle, load, nothing, read } from "@/client/api/atoms";
import { errorMessage } from "@/client/api/request";
import type { SqlResult, TimedSqlResult } from "@/client/api/sql";
import { isCut, isSqlBusy, rowsOf, timedSqlAtom } from "@/client/api/sql";
import { useResult } from "@/client/api/use-result";
import {
  Btn,
  CopyButton,
  PageFrame,
  PageHead,
  Panel,
  PanelHead,
  SectionMessage,
  Seg,
} from "@/client/components/optic";
import { SqlBusy } from "@/client/components/SqlBusy";
import {
  cellText,
  DataTable,
  useDataTable,
} from "@/client/components/table/DataTable";
import { TablePagination } from "@/client/components/table/TablePagination";
import {
  pageParam,
  pagingOf,
  sizeParam,
  textParam,
} from "@/client/lib/search-params";
import { fullNumber, isNumberColumn } from "@/client/panels/format";

const STARTER_QUERY = `select event, count() as events
from events
where timestamp > now() - interval 7 day
group by event
order by events desc
limit 20`;

type View = "table" | "json";

const VIEWS: readonly { value: View; label: string }[] = [
  { value: "table", label: "Table" },
  { value: "json", label: "JSON" },
];

type ResultRow = readonly unknown[];

const APPLE = /Mac|iPhone|iPad/u;

const runShortcut = () => (APPLE.test(navigator.userAgent) ? "⌘↵" : "Ctrl ↵");

const EmptyResult = () => (
  <SectionMessage
    icon={DatabaseIcon}
    title="The query returned no rows"
    divider
  />
);

const textCell = (value: unknown) => {
  const text = cellText(value);
  return <span title={text}>{text}</span>;
};

const ResultTable = ({
  result,
  page,
  size,
}: {
  readonly result: SqlResult;
  readonly page: number;
  readonly size: number;
}) => {
  const columns = useMemo(
    () =>
      result.columns.map((column, at): ColumnDef<ResultRow> =>
        isNumberColumn(result.results.map((row) => row[at]))
          ? {
              id: String(at),
              header: column,
              meta: { width: "minmax(120px, 1fr)", align: "end", mono: true },
              cell: ({ row: { original } }) => {
                const value = original[at];
                return typeof value === "number"
                  ? fullNumber(value, navigator.languages)
                  : cellText(value);
              },
            }
          : {
              id: String(at),
              header: column,
              meta: { width: "minmax(120px, 1fr)", mono: true },
              cell: ({ row: { original } }) => textCell(original[at]),
            },
      ),
    [result.columns, result.results],
  );
  const data = useMemo(() => [...result.results], [result.results]);
  const table = useDataTable<ResultRow>({
    data,
    columns,
    withPagination: true,
    state: { pagination: { pageIndex: page - 1, pageSize: size } },
  });
  return result.columns.length === 0 ? (
    <SectionMessage icon={DatabaseIcon} title="No columns" divider>
      Select the fields you want to see.
    </SectionMessage>
  ) : (
    <DataTable
      table={table}
      label="Results"
      footer={
        result.results.length === 0 ? (
          <EmptyResult />
        ) : (
          <TablePagination
            page={page}
            size={size}
            rows={table.getRowModel().rows.length}
            hasNext={table.getCanNextPage()}
            isLoading={false}
            sizeParam="size"
          />
        )
      }
    />
  );
};

const ResultJson = ({ result }: { readonly result: SqlResult }) => {
  const unique = new Set(result.columns).size === result.columns.length;
  const json = JSON.stringify(
    unique ? rowsOf(result) : { columns: result.columns, rows: result.results },
    null,
    2,
  );
  return (
    <div className="relative mx-(--o-pad) mb-(--o-pad) rounded-(--o-r-ctl) bg-(--o-well)">
      <pre
        aria-label="Results as JSON"
        className="m-0 max-h-[60vh] overflow-auto px-4 py-3.5 font-(family-name:--oh-mono) text-(length:--o-t-xs) leading-[18px] text-(--o-ink)"
      >
        {json}
      </pre>
      <CopyButton
        value={json}
        successMessage="Copied the JSON."
        className="absolute! top-2 right-2"
      />
    </div>
  );
};

const seconds = (elapsed: Duration.Duration) =>
  `${(Duration.toMillis(elapsed) / 1000).toLocaleString(undefined, {
    maximumSignificantDigits: 2,
  })} s`;

const rowCount = (result: SqlResult) => {
  const count = result.results.length;
  return `${count.toLocaleString()} ${count === 1 ? "row" : "rows"}`;
};

const Results = ({
  run: { result, elapsed },
  page,
  size,
}: {
  readonly run: TimedSqlResult;
  readonly page: number;
  readonly size: number;
}) => {
  const [view, setView] = useState<View>("table");
  return (
    <Panel open className="o-results">
      <PanelHead
        title="Results"
        count={`${rowCount(result)} in ${seconds(elapsed)}${isCut(result) ? ", result limit reached" : ""}`}
        actions={
          <Seg
            options={VIEWS}
            value={view}
            onChange={setView}
            label="Results view"
            size="sm"
          />
        }
      />
      {view === "table" ? (
        <ResultTable result={result} page={page} size={size} />
      ) : (
        <ResultJson result={result} />
      )}
    </Panel>
  );
};

const SqlSearch = Schema.Struct({
  q: textParam,
  page: pageParam,
  size: sizeParam,
});

const ROW_LIMIT = 1000;

const useDraft = (applied: string | undefined) => {
  const [draft, setDraft] = useState(applied ?? STARTER_QUERY);
  const [synced, setSynced] = useState(applied);
  if (synced !== applied) {
    setSynced(applied);
    setDraft(applied ?? STARTER_QUERY);
  }
  return [draft, setDraft] as const;
};

const resultOf = (projectId: number, applied: string | undefined) =>
  applied === undefined
    ? idle
    : timedSqlAtom({ projectId, query: applied, limit: ROW_LIMIT });

const QueryForm = ({
  draft,
  onDraft,
  onRun,
  pending = false,
  shortcut,
}: {
  readonly draft: string;
  readonly onDraft?: (draft: string) => void;
  readonly onRun?: () => void;
  readonly pending?: boolean;
  readonly shortcut?: string;
}) => (
  <form
    className="o-search o-lens o-thick o-cast oh-sql"
    aria-label="SQL"
    onSubmit={(event) => {
      event.preventDefault();
      onRun?.();
    }}
  >
    <label className="o-q">
      <DatabaseIcon aria-hidden />
      <textarea
        autoFocus
        value={draft}
        readOnly={onDraft === undefined}
        aria-label="SQL query"
        spellCheck={false}
        rows={Math.max(3, draft.split("\n").length)}
        onChange={(event) => {
          onDraft?.(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onRun?.();
          }
        }}
      />
    </label>
    <div className="o-search-tools">
      {shortcut === undefined ? null : (
        <kbd className="oh-kbd" aria-hidden>
          {shortcut}
        </kbd>
      )}
      <Btn
        type="submit"
        variant="primary"
        pending={pending}
        disabled={onRun === undefined}
        icon={<PlayIcon aria-hidden />}
      >
        Run
      </Btn>
    </div>
  </form>
);

const SqlPending = () => (
  <PageFrame
    head={<PageHead title="SQL" />}
    band={<QueryForm draft={Route.useSearch().q ?? STARTER_QUERY} />}
  >
    {null}
  </PageFrame>
);

const Sql = () => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const applied = search.q;
  const paging = pagingOf(search.page, search.size);
  const [draft, setDraft] = useDraft(applied);
  const results = useResult(resultOf(projectId, applied));
  const { result } = results;
  const failure = AsyncResult.isFailure(result)
    ? Option.some(errorOf(result.cause))
    : Option.none();
  const start = () => {
    if (draft.trim() === "") {
      return;
    }
    if (draft === applied) {
      results.retry();
      return;
    }
    void navigate({
      search: (previous) => ({ ...previous, q: draft, page: undefined }),
    });
  };
  return (
    <PageFrame
      head={<PageHead title="SQL" />}
      band={
        <QueryForm
          draft={draft}
          onDraft={setDraft}
          onRun={start}
          pending={result.waiting}
          shortcut={runShortcut()}
        />
      }
    >
      {Option.isSome(failure) && isSqlBusy(failure.value) ? (
        <Panel open>
          <SqlBusy what="This page" onRetry={results.retry} />
        </Panel>
      ) : null}
      {Option.isSome(failure) && !isSqlBusy(failure.value) ? (
        <Panel open>
          <SectionMessage
            icon={WarningCircleIcon}
            tone="bad"
            title="The query failed"
          >
            {errorMessage(failure.value)}
          </SectionMessage>
        </Panel>
      ) : null}
      {AsyncResult.isSuccess(result) ? (
        <Results run={result.value} page={paging.page} size={paging.size} />
      ) : null}
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/sql")({
  validateSearch: Schema.toStandardSchemaV1(SqlSearch),
  loaderDeps: ({ search: { q } }) => ({ q }),
  ssr: false,
  loader: ({ context, cause, params: { projectId }, deps: { q } }) =>
    load(context, cause, {
      critical: nothing,
      deferred:
        q === undefined || cause === "preload"
          ? nothing
          : read(resultOf(projectId, q)),
    }),
  pendingComponent: SqlPending,
  component: Sql,
});
