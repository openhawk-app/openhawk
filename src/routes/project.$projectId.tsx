import {
  createFileRoute,
  isNotFound,
  notFound,
  Outlet,
  useMatches,
  useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";

import { load, read, readAll } from "@/client/api/atoms";
import { meAtom } from "@/client/api/me";
import {
  processingAtom,
  projectAtom,
  projectsAtom,
} from "@/client/api/projects";
import { AppShell } from "@/client/components/AppShell";
import { PagePending } from "@/client/components/QueryState";
import { PROJECT_MISSING } from "@/client/components/RouteError";
import { fromBrowserStorage } from "@/client/lib/browser-storage";
import { saveLastProject } from "@/client/lib/last-project";
import { isProjectIdText } from "@/server/lib/ids";

const ProjectLayout = () => {
  const { projectId } = Route.useParams();
  useEffect(() => {
    fromBrowserStorage(saveLastProject(projectId));
  }, [projectId]);
  return (
    <AppShell projectId={projectId}>
      <Outlet key={projectId} />
    </AppShell>
  );
};

const ProjectPending = () => {
  const { projectId } = Route.useParams();
  const router = useRouter();
  const page = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const Pending =
    page === undefined || page === Route.id
      ? undefined
      : router.routesById[page].options.pendingComponent;
  return (
    <AppShell projectId={projectId}>
      {Pending === undefined ? <PagePending title="" /> : <Pending />}
    </AppShell>
  );
};

const missingProject = (failure: unknown) => {
  if (isNotFound(failure)) {
    throw notFound({ data: PROJECT_MISSING });
  }
};

export const Route = createFileRoute("/project/$projectId")({
  params: {
    parse: ({ projectId }) => {
      const id = Number(projectId);
      if (!isProjectIdText(projectId) || id <= 0) {
        throw notFound({ data: PROJECT_MISSING });
      }
      return { projectId: id };
    },
    stringify: ({ projectId }) => ({ projectId: String(projectId) }),
  },
  ssr: "data-only",
  loader: ({ context, cause, params: { projectId } }) =>
    load(context, cause, {
      critical: read(projectAtom(projectId)),
      deferred: readAll([projectsAtom, meAtom, processingAtom(projectId)]),
    })?.catch(missingProject),
  pendingComponent: ProjectPending,
  component: ProjectLayout,
});
