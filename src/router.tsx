import { scheduleTask } from "@effect/atom-react";
import type { EveryAppUser } from "@every-app/sdk/server";
import { createRouter } from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import type { Layer } from "effect";
import { Atom, AtomRegistry, Hydration } from "effect/reactivity";

import type { Loading } from "@/client/api/atoms";
import { runtime } from "@/client/api/atoms";
import type { Services } from "@/client/api/request";
import { LoadingRows } from "@/client/components/QueryState";
import { RouteError, RouteNotFound } from "@/client/components/RouteError";
import { PRELOAD_DELAY_MS } from "@/client/lib/preload-intent";

import { routeTree } from "./routeTree.gen.ts";

interface PageRequest {
  readonly api: Layer.Layer<Services>;
  readonly user: EveryAppUser | null;
  readonly nonce: string;
}

declare module "@tanstack/react-router" {
  interface Register {
    server: { requestContext: PageRequest };
  }
}

const registry = (
  initialValues: readonly (readonly [Atom.Atom<unknown>, unknown])[],
) => AtomRegistry.make({ scheduleTask, defaultIdleTTL: 400, initialValues });

const loading = (request: PageRequest | undefined): Loading =>
  request === undefined
    ? { atoms: registry([]), stage: { kind: "browser" } }
    : {
        atoms: registry([Atom.initialValue(runtime.layer, request.api)]),
        stage: { kind: "server" },
      };

export const getRouter = () => {
  const request = getGlobalStartContext();
  const context = loading(request);
  return createRouter({
    routeTree,
    context,
    ...(request === undefined ? {} : { ssr: { nonce: request.nonce } }),
    dehydrate: () => ({ atoms: Hydration.dehydrate(context.atoms) }),
    hydrate: ({ atoms }) => {
      Hydration.hydrate(context.atoms, atoms);
    },
    scrollRestoration: true,
    scrollToTopSelectors: [".o-scroll"],
    defaultPreload: "intent",
    defaultPreloadDelay: PRELOAD_DELAY_MS,
    defaultPreloadStaleTime: 0,
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
    defaultPendingComponent: LoadingRows,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: RouteNotFound,
  });
};
