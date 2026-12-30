import { RegistryContext } from "@effect/atom-react";
import { IconContext } from "@phosphor-icons/react";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Toaster } from "sonner";

import type { Loading } from "@/client/api/atoms";
import hawkUrl from "@/client/assets/hawk.svg?url&no-inline";
import { TooltipProvider } from "@/client/components/ui/tooltip";
import {
  themePreferenceInitScript,
  useThemePreference,
} from "@/client/lib/theme";
import { getGatewayUrl } from "@/serverFunctions/gateway";

import appCss from "@/client/styles/app.css?url";

const ICONS = { size: 24, weight: "bold" } as const;

const ThemedToaster = () => {
  const { themePreference } = useThemePreference();
  return <Toaster theme={themePreference} position="bottom-right" />;
};

const RootDocument = ({ children }: { readonly children: ReactNode }) => {
  const atoms = Route.useRouteContext({ select: (context) => context.atoms });
  const nonce = useRouter().options.ssr?.nonce;
  return (
    <html lang="en" data-finish="optic" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: themePreferenceInitScript }}
        />
        <HeadContent />
      </head>
      <body>
        <div className="o-ground" aria-hidden />
        <RegistryContext.Provider value={atoms}>
          <IconContext.Provider value={ICONS}>
            <TooltipProvider>
              {children}
              <ThemedToaster />
            </TooltipProvider>
          </IconContext.Provider>
        </RegistryContext.Provider>
        <Scripts />
      </body>
    </html>
  );
};

export const Route = createRootRouteWithContext<Loading>()({
  loader: () => getGatewayUrl(),
  staleTime: Infinity,
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: () => ({
    meta: [
      { title: "OpenHawk" },
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "referrer", content: "same-origin" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
    ],
    links: [
      {
        rel: "preload",
        href: "/fonts/instrument-sans-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "stylesheet", href: appCss },
      { rel: "license", href: "/static/THIRD_PARTY_NOTICES.md" },
      { rel: "license", href: "/static/PACKAGE_LICENSES.md" },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "icon", href: hawkUrl, type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  component: Outlet,
  shellComponent: RootDocument,
});
