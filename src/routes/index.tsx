import { FolderIcon } from "@phosphor-icons/react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { toast } from "sonner";

import { errorOf, load, nothing, read } from "@/client/api/atoms";
import { MEMBER_LEVEL, meAtom } from "@/client/api/me";
import { createProject, projectsAtom } from "@/client/api/projects";
import { errorMessage } from "@/client/api/request";
import { dataOf, useAction, useResult } from "@/client/api/use-result";
import { BareShell } from "@/client/components/AppShell";
import {
  Btn,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";
import { LoadingRows, QueryState } from "@/client/components/QueryState";
import { fromBrowserStorage } from "@/client/lib/browser-storage";
import { lastProject } from "@/client/lib/last-project";

const CreateProject = () => {
  const navigate = useNavigate();
  const create = useAction(createProject);
  return (
    <Btn
      variant="primary"
      pending={create.pending}
      disabled={create.pending}
      onClick={() => {
        void create.run().then((exit) => {
          if (Exit.isSuccess(exit)) {
            void navigate({
              to: "/project/$projectId",
              params: { projectId: exit.value.id },
              replace: true,
            });
            return;
          }
          toast.error(errorMessage(errorOf(exit.cause)));
        });
      }}
    >
      Create project
    </Btn>
  );
};

const NoProject = () => {
  const me = dataOf(useResult(meAtom));
  const level = me?.organization?.membership_level ?? MEMBER_LEVEL;
  const admin = level > MEMBER_LEVEL;
  return (
    <>
      <PageHead title="OpenHawk" />
      <Panel className="text-(length:--o-t-sm)">
        <SectionMessage
          size="page"
          icon={FolderIcon}
          title="No project yet"
          actions={admin ? <CreateProject /> : null}
        >
          {admin
            ? "Create one to start capturing."
            : "An admin can create one to start capturing."}
        </SectionMessage>
      </Panel>
    </>
  );
};

const homeProject = (list: readonly { readonly id: number }[]) => {
  const last = fromBrowserStorage(lastProject);
  return list.find((each) => each.id === last) ?? list.at(0);
};

const Home = () => {
  const projects = useResult(projectsAtom);
  return (
    <BareShell>
      <QueryState query={projects}>{() => <NoProject />}</QueryState>
    </BareShell>
  );
};

export const Route = createFileRoute("/")({
  ssr: false,
  loader: async ({ context, cause }) => {
    await load(context, cause, {
      critical: read(projectsAtom),
      deferred: nothing,
    });
    const projects = context.atoms.get(projectsAtom);
    const project = AsyncResult.isSuccess(projects)
      ? homeProject(projects.value)
      : undefined;
    if (project !== undefined) {
      throw redirect({
        to: "/project/$projectId",
        params: { projectId: project.id },
        replace: true,
      });
    }
  },
  pendingComponent: () => (
    <BareShell>
      <LoadingRows />
    </BareShell>
  ),
  component: Home,
});
