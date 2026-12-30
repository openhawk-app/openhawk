import type { EveryAppUser } from "@every-app/sdk/server";
import { Cause, ConfigProvider, Effect, Option, Result } from "effect";

import { servedByApi } from "../../server/api-paths.ts";
import type { Member, Role } from "../../server/api/members.ts";
import {
  MembersUnavailable,
  requestMembers,
} from "../../server/api/members.ts";
import {
  logServerError,
  serverErrorOf,
} from "../../server/http/server-errors.ts";
import type { Identity } from "../../server/identity.ts";
import { uuid5WebCrypto } from "../../server/lib/uuid5.ts";
import { accessEmail } from "../../server/standalone/access.ts";
import { MCP_PATH } from "../../server/standalone/mcp-path.ts";
import { serveMcp } from "../../server/standalone/mcp.ts";
import type { AccessSettings } from "../../server/standalone/settings.ts";
import { accessSettings } from "../../server/standalone/settings.ts";
import { toolDefinitions } from "../../server/tools/index.ts";
import type { EventQueryFor } from "../cloudflare/worker-env.ts";
import { toolResources } from "../cloudflare/worker-env.ts";

const ORGANIZATION = {
  id: "b7f7e332-f54c-4bfa-9b48-857cfcfd76d4",
  name: "standalone",
};

const memberId = (email: string) => uuid5WebCrypto(ORGANIZATION.id, email);

const roleOf = (settings: AccessSettings, email: string): Role =>
  settings.emails[0] === email ? "owner" : "admin";

const settingsOf = (env: unknown) =>
  accessSettings.parse(ConfigProvider.fromUnknown(env));

const userFor = (settings: AccessSettings, email: string) =>
  Effect.map(memberId(email), (id): EveryAppUser => ({
    id,
    email,
    orgId: ORGANIZATION.id,
    orgName: ORGANIZATION.name,
    orgRole: roleOf(settings, email),
    channel: "web",
    actor: { sub: id },
    scopes: ["*"],
    jti: "",
  }));

const refused = (status: number, error: string, message: string) =>
  Response.json({ error, message }, { status });

const membersOf = (env: Env) =>
  requestMembers(
    settingsOf(env).pipe(
      Effect.flatMap((settings) =>
        Effect.forEach(settings.emails, (email) =>
          Effect.map(memberId(email), (id): Member => ({
            id,
            email,
            name: "",
            role: roleOf(settings, email),
          })),
        ),
      ),
      Effect.mapError((cause) => new MembersUnavailable({ cause })),
    ),
  );

export const accessIdentity = (eventQuery: EventQueryFor): Identity => {
  const tools = toolDefinitions(toolResources(membersOf, eventQuery));
  return {
    serve: (handler, request, env, ctx) =>
      Effect.gen(function* () {
        const settings = yield* Effect.result(settingsOf(env));
        if (Result.isFailure(settings)) {
          yield* logServerError(
            serverErrorOf({
              method: request.method,
              route: "unrouted",
              status: 500,
              cause: Cause.fail(settings.failure),
            }),
          );
          return refused(500, "misconfigured", settings.failure.message);
        }
        const { pathname } = new URL(request.url);
        const forTools = pathname === MCP_PATH;
        const { audience, mcpAudience } = settings.success;
        const email = yield* accessEmail(
          request,
          settings.success,
          forTools ? mcpAudience : audience,
        );
        const user = Option.isNone(email)
          ? null
          : yield* userFor(settings.success, email.value);
        if (user === null && !servedByApi(pathname)) {
          return refused(
            401,
            "unauthenticated",
            "Sign in with Cloudflare Access.",
          );
        }
        return yield* Effect.promise(() =>
          forTools && user !== null
            ? serveMcp(tools, {
                request,
                env,
                ctx,
                user: { ...user, channel: "mcp" },
              })
            : Promise.resolve(handler(request, env, ctx, user)),
        );
      }),
    members: membersOf,
  };
};
