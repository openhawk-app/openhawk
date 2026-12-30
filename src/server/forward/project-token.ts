import { Context, Effect, Layer, Option } from "effect";

import type { Database as RequestDatabase } from "../../db/database.ts";
import { Database } from "../http/request-services.ts";
import { projectSettings } from "../ingest/project-tokens.ts";
import { TokenCache } from "../ingest/token-authority.ts";
import { WebCryptoLayer } from "../lib/crypto.ts";

export const IsProjectToken = Context.Reference<
  (token: string) => Effect.Effect<boolean, unknown>
>("openhawk/forward/IsProjectToken", {
  defaultValue: () => () => Effect.succeed(false),
});

export const projectTokensIn =
  (database: RequestDatabase, tokens: TokenCache["Service"]) =>
  (token: string) =>
    Effect.scoped(
      Effect.flatMap(Layer.build(WebCryptoLayer), (crypto) =>
        Effect.map(projectSettings(token), Option.isSome).pipe(
          Effect.provideContext(crypto),
          Effect.provideService(Database, database),
          Effect.provideService(TokenCache, tokens),
        ),
      ),
    );
