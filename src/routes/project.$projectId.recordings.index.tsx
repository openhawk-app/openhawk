import { MagnifyingGlassIcon, PlayCircleIcon } from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { useMemo } from "react";

import { recordingsMatchingAtom } from "@/client/api/activity";
import { load, read, readAll } from "@/client/api/atoms";
import { projectAtom, recordsSessions } from "@/client/api/projects";
import { dataOf, LOADING, useResult } from "@/client/api/use-result";
import { RecordingOff } from "@/client/components/CaptureSettings";
import { FinishSetup, useNeedsSetup } from "@/client/components/FinishSetup";
import {
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";
import { recordingListColumns } from "@/client/components/RecordingTable";
import { SearchBand } from "@/client/components/SearchBand";
import { PagedTable } from "@/client/components/table/PagedTable";
import {
  pageParam,
  pagingOf,
  sizeParam,
  textOrNone,
  textParam,
} from "@/client/lib/search-params";
import type { ProjectDetail } from "@/server/api/project-schemas";

const RecordingsSearch = Schema.Struct({
  q: textParam,
  page: pageParam,
  size: sizeParam,
});

const recordingsOf = (
  projectId: number,
  { q = "", page, size }: typeof RecordingsSearch.Type,
) =>
  recordingsMatchingAtom({
    projectId,
    text: q.trim(),
    paging: pagingOf(page, size),
  });

const NoRecordings = ({
  project,
}: {
  readonly project: typeof ProjectDetail.Type | undefined;
}) =>
  project === undefined || recordsSessions(project) ? (
    <SectionMessage icon={PlayCircleIcon} title="No recordings yet" size="page">
      Recordings show up here after someone visits your site.
    </SectionMessage>
  ) : (
    <RecordingOff project={project} />
  );

const RecordingSearch = ({
  pending = false,
}: {
  readonly pending?: boolean;
}) => {
  const { q = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SearchBand
      value={q}
      pending={pending}
      label="Recordings"
      placeholder="Search by email, name, ID or page"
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
  );
};

const RecordingsPending = () => {
  const { projectId } = Route.useParams();
  const { page, size } = Route.useSearch();
  const columns = useMemo(() => recordingListColumns(projectId), [projectId]);
  return (
    <PageFrame
      head={<PageHead title="Recordings" />}
      band={<RecordingSearch pending />}
    >
      <Panel open className="o-results">
        <PagedTable
          label="Recordings"
          query={LOADING}
          columns={columns}
          rowId={(recording) => recording.session_id}
          paging={pagingOf(page, size)}
          sizeParam="size"
          tall
          empty={null}
        />
      </Panel>
    </PageFrame>
  );
};

const Recordings = () => {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const isSearching = search.q !== undefined;
  const paging = pagingOf(search.page, search.size);
  const recordings = useResult(recordingsOf(projectId, search));
  const columns = useMemo(() => recordingListColumns(projectId), [projectId]);
  const shown = dataOf(recordings);
  const project = dataOf(useResult(projectAtom(projectId)));
  const needsSetup = useNeedsSetup(projectId);
  const none =
    !isSearching &&
    paging.page === 1 &&
    shown?.rows.length === 0 &&
    shown.next === null;
  if (none && needsSetup === undefined) {
    return <RecordingsPending />;
  }
  if (none && needsSetup === true) {
    return <FinishSetup projectId={projectId} page="Recordings" />;
  }
  return (
    <PageFrame
      head={<PageHead title="Recordings" />}
      band={none ? null : <RecordingSearch />}
    >
      <Panel open className="o-results">
        <PagedTable
          label="Recordings"
          query={recordings}
          columns={columns}
          rowId={(recording) => recording.session_id}
          paging={paging}
          sizeParam="size"
          tall
          empty={
            isSearching ? (
              <SectionMessage icon={MagnifyingGlassIcon} title="No matches">
                Try another email, name, ID or page.
              </SectionMessage>
            ) : (
              <NoRecordings project={project} />
            )
          }
        />
      </Panel>
    </PageFrame>
  );
};

export const Route = createFileRoute("/project/$projectId/recordings/")({
  validateSearch: Schema.toStandardSchemaV1(RecordingsSearch),
  loaderDeps: ({ search }) => search,
  ssr: false,
  loader: ({ context, cause, params: { projectId }, deps }) =>
    load(context, cause, {
      critical: read(recordingsOf(projectId, deps)),
      deferred: readAll([projectAtom(projectId)]),
    }),
  pendingComponent: RecordingsPending,
  component: Recordings,
});
