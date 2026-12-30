import {
  KeyIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import { Exit } from "effect";
import { useState } from "react";
import { toast } from "sonner";

import { errorOf, load, read } from "@/client/api/atoms";
import type { ApiKey } from "@/client/api/keys";
import { keysAtom, revokeKey } from "@/client/api/keys";
import { projectAtom } from "@/client/api/projects";
import { errorMessage } from "@/client/api/request";
import { useAction, useResult } from "@/client/api/use-result";
import { CaptureSettings } from "@/client/components/CaptureSettings";
import { ExistingTokenDialog } from "@/client/components/ExistingTokenDialog";
import { InstallCode, ProjectToken } from "@/client/components/InstallSnippet";
import { RelativeTime } from "@/client/components/Metadata";
import {
  Btn,
  btnClass,
  ConfirmAction,
  PageFrame,
  PageHead,
  Panel,
  PanelHead,
  SectionMessage,
  Seg,
} from "@/client/components/optic";
import {
  EditKeyDialog,
  NewKeyDialog,
  reachOf,
} from "@/client/components/PersonalApiKeyDialog";
import {
  LoadingRows,
  QueryError,
  QueryState,
} from "@/client/components/QueryState";
import type { ThemePreference } from "@/client/lib/theme";
import { useThemePreference } from "@/client/lib/theme";

const THEMES: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const RevokeButton = ({ apiKey }: { readonly apiKey: ApiKey }) => {
  const [open, setOpen] = useState(false);
  const revoke = useAction(revokeKey(apiKey.id));
  return (
    <>
      <button
        type="button"
        className={`${btnClass("quiet", "sm")} o-icon-btn oh-revoke`}
        aria-label={`Revoke ${apiKey.label}`}
        onClick={() => {
          setOpen(true);
        }}
      >
        <TrashIcon aria-hidden />
      </button>
      {open ? (
        <ConfirmAction
          title={`Revoke ${apiKey.label}?`}
          confirmLabel="Revoke"
          pending={revoke.pending}
          onConfirm={() => {
            void revoke.run().then((exit) => {
              if (Exit.isSuccess(exit)) {
                setOpen(false);
                toast.success(`Revoked ${apiKey.label}.`);
              } else {
                toast.error(errorMessage(errorOf(exit.cause)));
              }
            });
          }}
          onClose={() => {
            setOpen(false);
          }}
        >
          It reaches {reachOf(apiKey)}. Anything that uses it stops working at
          once.
        </ConfirmAction>
      ) : null}
    </>
  );
};

const EditButton = ({ apiKey }: { readonly apiKey: ApiKey }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`${btnClass("quiet", "sm")} o-icon-btn`}
        aria-label={`Edit ${apiKey.label}`}
        onClick={() => {
          setOpen(true);
        }}
      >
        <PencilSimpleIcon aria-hidden />
      </button>
      {open ? (
        <EditKeyDialog
          apiKey={apiKey}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
};

const KeyList = ({ keys }: { readonly keys: readonly ApiKey[] }) =>
  keys.length === 0 ? (
    <SectionMessage icon={KeyIcon} title="No personal API keys" divider>
      Make one to call the API from a script.
    </SectionMessage>
  ) : (
    <ul className="oh-rows" aria-label="API keys">
      {keys.map((key) => (
        <li key={key.id}>
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4">
            <p className="oh-row-name min-w-40 flex-1 max-sm:basis-full">
              {key.label}
            </p>
            <p className="oh-row-sub">
              <code>{key.mask_value}</code>
            </p>
            <p className="oh-row-sub sm:w-32 sm:text-right">
              {key.last_used_at === null ? (
                "Never used"
              ) : (
                <>
                  Used <RelativeTime iso={key.last_used_at} />
                </>
              )}
            </p>
          </div>
          <div className="-mr-1.5 flex items-center gap-1">
            <EditButton apiKey={key} />
            <RevokeButton apiKey={key} />
          </div>
        </li>
      ))}
    </ul>
  );

const WIDTH = "max-w-[52rem]";

const ThemeRow = () => {
  const { themePreference, setThemePreference } = useThemePreference();
  return (
    <div className="oh-setting">
      <p className="oh-row-name">Theme</p>
      <Seg
        options={THEMES}
        value={themePreference}
        onChange={setThemePreference}
        label="Theme"
        size="sm"
      />
    </div>
  );
};

const InstallLoading = () =>
  ["Project token", "Install code"].map((title) => (
    <Panel key={title} open className={WIDTH}>
      <section className="oh-code-section">
        <PanelHead title={title} />
        <LoadingRows />
      </section>
    </Panel>
  ));

const Settings = () => {
  const { projectId } = Route.useParams();
  const project = useResult(projectAtom(projectId));
  const keys = useResult(keysAtom);
  const [creating, setCreating] = useState(false);
  const [changingToken, setChangingToken] = useState(false);
  return (
    <PageFrame head={<PageHead title="Settings" />}>
      <QueryState
        query={project}
        loading={<InstallLoading />}
        renderError={(error) => (
          <Panel open className={WIDTH}>
            <QueryError error={error} onRetry={project.retry} />
          </Panel>
        )}
      >
        {({ api_token: token }) => (
          <>
            <Panel open className={WIDTH}>
              <ProjectToken
                token={token}
                onReplace={() => {
                  setChangingToken(true);
                }}
              />
            </Panel>
            <Panel open className={WIDTH}>
              <InstallCode token={token} />
            </Panel>
          </>
        )}
      </QueryState>
      <Panel open className={WIDTH}>
        <PanelHead title="Preferences" />
        <CaptureSettings projectId={projectId} />
        <ThemeRow />
      </Panel>
      <Panel open className={WIDTH}>
        <PanelHead
          title="Personal API keys"
          actions={
            <Btn
              variant="primary"
              size="sm"
              icon={<PlusIcon aria-hidden />}
              onClick={() => {
                setCreating(true);
              }}
            >
              New key
            </Btn>
          }
        />
        <QueryState query={keys}>
          {(list) => (
            <KeyList
              keys={list.filter(
                (key) =>
                  key.scoped_teams.length === 0 ||
                  key.scoped_teams.includes(projectId),
              )}
            />
          )}
        </QueryState>
      </Panel>
      {changingToken ? (
        <ExistingTokenDialog
          projectId={projectId}
          onClose={() => {
            setChangingToken(false);
          }}
        />
      ) : null}
      {creating ? (
        <NewKeyDialog
          projectId={projectId}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </PageFrame>
  );
};

const SettingsPending = () => (
  <PageFrame head={<PageHead title="Settings" />}>
    <InstallLoading />
    <Panel open className={WIDTH}>
      <PanelHead title="Preferences" />
      <LoadingRows />
    </Panel>
    <Panel open className={WIDTH}>
      <PanelHead title="Personal API keys" />
      <LoadingRows />
    </Panel>
  </PageFrame>
);

export const Route = createFileRoute("/project/$projectId/settings")({
  ssr: false,
  loader: ({ context, cause, params: { projectId } }) =>
    load(context, cause, {
      critical: read(projectAtom(projectId)),
      deferred: read(keysAtom),
    }),
  pendingComponent: SettingsPending,
  component: Settings,
});
