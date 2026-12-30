import { useAtomRefresh, useAtomSet } from "@effect/atom-react";
import { PlusIcon } from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import { Effect, Exit, Option, Schema } from "effect";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { errorOf, load, read, readAll } from "@/client/api/atoms";
import type { Dashboard, Tile } from "@/client/api/dashboards";
import {
  dashboardAtom,
  dashboardListAtom,
  removeTileAtom,
  selectedDashboard,
  swapTilesAtom,
  titleOf,
  useActiveDashboard,
} from "@/client/api/dashboards";
import { projectAtom } from "@/client/api/projects";
import { errorMessage } from "@/client/api/request";
import { dataOf, failureOf, useResult } from "@/client/api/use-result";
import { RangeSelect } from "@/client/components/EventRange";
import { FirstEvents, useIngested } from "@/client/components/FirstRun";
import { Btn, PageFrame, PageHead, Panel } from "@/client/components/optic";
import { QueryError, QueryState } from "@/client/components/QueryState";
import { idParam, optionalParam } from "@/client/lib/search-params";
import { savedRange, tileQuery } from "@/client/panels/dashboard-range";
import {
  EmptyBoard,
  DashboardUnavailable,
  LoadingTiles,
  MissingDashboard,
} from "@/client/panels/DashboardActions";
import type { Choices } from "@/client/panels/DashboardMenu";
import { DashboardTitle } from "@/client/panels/DashboardMenu";
import { Panel as DashboardTile } from "@/client/panels/Panel";
import { AddPanelDialog } from "@/client/panels/PanelEditor";
import { panelAtom } from "@/client/panels/run-panel";
import { templateOf } from "@/client/panels/templates";
import { swapped } from "@/client/panels/tile-moves";

import type { Range } from "../shared/dashboard-ranges.ts";
import { DEFAULT_RANGE, RANGES } from "../shared/dashboard-ranges.ts";

const DashboardSearch = Schema.Struct({
  dashboard: idParam,
  range: optionalParam(
    Schema.Union([
      Schema.Literals(["1h", "24h"]),
      Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(
        Schema.decodeTo(Schema.Literals([7, 30, 90])),
      ),
    ]),
  ),
});

const DashboardRange = ({ saved }: { readonly saved: Range }) => {
  const { range = saved } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <RangeSelect
      range={range}
      ranges={RANGES}
      align="end"
      onPick={(picked) => {
        void navigate({
          search: (previous) => ({
            ...previous,
            range: picked === saved ? undefined : picked,
          }),
        });
      }}
    />
  );
};

const DashboardActions = ({
  ranged = true,
  saved = DEFAULT_RANGE,
  onAdd,
}: {
  readonly ranged?: boolean;
  readonly saved?: Range;
  readonly onAdd?: () => void;
}) => (
  <>
    {ranged ? <DashboardRange saved={saved} /> : null}
    <Btn
      variant="primary"
      icon={<PlusIcon aria-hidden />}
      disabled={onAdd === undefined}
      onClick={onAdd}
    >
      Add chart
    </Btn>
  </>
);

const DashboardPending = () => {
  const { projectId } = Route.useParams();
  const project = dataOf(useResult(projectAtom(projectId)));
  const charted = project?.ingested_event !== false;
  return (
    <PageFrame
      head={
        <PageHead
          title="Dashboard"
          actions={charted ? <DashboardActions /> : null}
        />
      }
    >
      {charted ? <LoadingTiles /> : <FirstEvents projectId={projectId} />}
    </PageFrame>
  );
};

const dashboardReads = (
  projectId: number,
  { dashboard: requested, range }: typeof DashboardSearch.Type,
) => {
  const list = read(dashboardListAtom(projectId));
  const project = read(projectAtom(projectId));
  const detail = (dashboardId: number | null) =>
    read(dashboardAtom({ projectId, dashboardId }));
  const shown = Effect.all(
    [
      requested === undefined
        ? Effect.flatMap(
            Effect.all([list, project], { concurrency: "unbounded" }),
            ([{ results }, { primary_dashboard: primary }]) =>
              detail(selectedDashboard(results, requested, primary)),
          )
        : Effect.map(
            Effect.all([list, detail(requested)], {
              concurrency: "unbounded",
            }),
            ([, found]) => found,
          ),
      project,
    ],
    { concurrency: "unbounded" },
  );
  const charts = Effect.flatMap(
    shown,
    ([dashboard, { ingested_event: ingested }]) =>
      dashboard === null || !ingested
        ? Effect.void
        : readAll(
            dashboard.tiles.flatMap((tile) => {
              const { shown: query } = tileQuery(
                tile,
                range ?? savedRange(dashboard),
              );
              return query === undefined
                ? []
                : [panelAtom({ projectId, query })];
            }),
          ),
  );
  return {
    critical: shown,
    deferred: charts,
  };
};

const Tiles = ({
  projectId,
  tiles,
  range,
  onMove,
  onRemove,
}: {
  readonly projectId: number;
  readonly tiles: Dashboard["tiles"];
  readonly range: Range;
  readonly onMove: (from: number, to: number) => void;
  readonly onRemove: (tile: Tile) => void;
}) =>
  tiles.length === 0 ? (
    <EmptyBoard />
  ) : (
    <div className="oh-tiles">
      {tiles.map((tile, at) => (
        <DashboardTile
          key={tile.id}
          projectId={projectId}
          tile={tile}
          range={range}
          at={at}
          count={tiles.length}
          onMove={(to) => {
            onMove(at, to);
          }}
          onRemove={() => {
            onRemove(tile);
          }}
        />
      ))}
    </div>
  );

type Save = () => Promise<Exit.Exit<Dashboard, unknown>>;

const Board = ({
  projectId,
  dashboard,
  choices,
  charted,
}: {
  readonly projectId: number;
  readonly dashboard: Dashboard;
  readonly choices: Choices;
  readonly charted: boolean;
}) => {
  const board = { projectId, dashboardId: dashboard.id };
  const shown = dashboardAtom(board);
  const setDashboard = useAtomSet(shown);
  const refresh = useAtomRefresh(shown);
  const removeTile = useAtomSet(removeTileAtom(board), { mode: "promiseExit" });
  const swapTiles = useAtomSet(swapTilesAtom(board), { mode: "promiseExit" });
  const own = savedRange(dashboard);
  const { range = own } = Route.useSearch();
  const [adding, setAdding] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const send = async (save: Save) => {
    const saved = await save();
    pending.current -= 1;
    if (Exit.isSuccess(saved)) {
      if (pending.current === 0) {
        refresh();
      }
      return true;
    }
    toast.error(errorMessage(errorOf(saved.cause)));
    refresh();
    return false;
  };
  const patchTiles = (
    tiles: Dashboard["tiles"],
    save: Save,
  ): Promise<boolean> => {
    setDashboard({ ...dashboard, tiles });
    pending.current += 1;
    const sent = queue.current.then(async () => send(save));
    queue.current = sent;
    return sent;
  };
  const move = (from: number, to: number) => {
    const ahead = dashboard.tiles[Math.max(from, to)]?.id;
    const behind = dashboard.tiles[Math.min(from, to)]?.id;
    if (ahead === undefined || behind === undefined) {
      return;
    }
    const swap = { ahead, behind };
    void patchTiles(swapped(dashboard.tiles, swap), async () =>
      swapTiles(swap),
    );
  };
  const remove = (tile: Tile) => {
    void patchTiles(
      dashboard.tiles.filter((each) => each.id !== tile.id),
      async () => removeTile(tile.id),
    ).then((removed) => {
      if (removed) {
        toast.success(`Removed ${titleOf(tile)}.`);
      }
    });
  };
  return (
    <PageFrame
      head={
        <PageHead
          title={
            <DashboardTitle
              charted={charted}
              projectId={projectId}
              choices={choices}
              dashboard={dashboard}
            />
          }
          actions={
            charted ? (
              <DashboardActions
                ranged={dashboard.tiles.length > 0}
                saved={own}
                onAdd={() => {
                  setAdding(true);
                }}
              />
            ) : null
          }
        />
      }
    >
      <FirstEvents projectId={projectId} />
      {charted ? (
        <Tiles
          projectId={projectId}
          tiles={dashboard.tiles}
          range={range}
          onMove={move}
          onRemove={remove}
        />
      ) : null}
      {adding ? (
        <AddPanelDialog
          projectId={projectId}
          dashboardId={dashboard.id}
          onBoard={
            new Set(
              dashboard.tiles.flatMap((tile) => {
                const { saved } = tileQuery(tile, range);
                const kind =
                  saved === undefined ? undefined : templateOf(saved)?.kind;
                return kind === undefined ? [] : [kind];
              }),
            )
          }
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </PageFrame>
  );
};

const DashboardPage = () => {
  const { projectId } = Route.useParams();
  const {
    detail: dashboard,
    list,
    requested,
    choices,
  } = useActiveDashboard(projectId);
  const charted = useIngested(projectId);
  const listFailure = failureOf(list.result);
  if (Option.isSome(listFailure)) {
    return (
      <PageFrame head={<PageHead title="Dashboard" />}>
        <Panel>
          <QueryError error={listFailure.value} onRetry={list.retry} />
        </Panel>
      </PageFrame>
    );
  }
  if (Option.isSome(failureOf(dashboard.result)) && requested !== undefined) {
    return <DashboardUnavailable projectId={projectId} />;
  }
  return (
    <QueryState
      query={dashboard}
      loading={<DashboardPending />}
      renderError={(failure) => (
        <PageFrame head={<PageHead title="Dashboard" />}>
          <FirstEvents projectId={projectId} />
          <Panel>
            <QueryError error={failure} onRetry={dashboard.retry} />
          </Panel>
        </PageFrame>
      )}
    >
      {(found) =>
        found === null ? (
          <PageFrame
            head={
              <PageHead
                title={
                  <DashboardTitle
                    charted={charted}
                    projectId={projectId}
                    choices={choices}
                    dashboard={null}
                  />
                }
              />
            }
          >
            <FirstEvents projectId={projectId} />
            <MissingDashboard />
          </PageFrame>
        ) : (
          <Board
            choices={choices}
            key={`${projectId}-${found.id}`}
            projectId={projectId}
            dashboard={found}
            charted={charted}
          />
        )
      }
    </QueryState>
  );
};

const MissingRequested = () => (
  <DashboardUnavailable projectId={Route.useParams().projectId} />
);

export const Route = createFileRoute("/project/$projectId/")({
  validateSearch: Schema.toStandardSchemaV1(DashboardSearch),
  loaderDeps: ({ search: { dashboard, range } }) => ({ dashboard, range }),
  ssr: "data-only",
  loader: ({ context, cause, params: { projectId }, deps }) =>
    load(context, cause, dashboardReads(projectId, deps)),
  pendingComponent: DashboardPending,
  notFoundComponent: () => <MissingRequested />,
  component: DashboardPage,
});
