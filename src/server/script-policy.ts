import { Effect } from "effect";
import type { SecureRandom } from "effect/crypto";

import { newUuid } from "./lib/ids.ts";

const scriptPolicy = (nonce: string) =>
  `script-src 'self' 'nonce-${nonce}'; base-uri 'self'; frame-ancestors 'none'`;

export const withScriptPolicy = (
  render: (nonce: string) => Promise<Response>,
): Effect.Effect<Response, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const nonce = yield* newUuid;
    const page = yield* Effect.promise(() => render(nonce));
    const response = new Response(page.body, page);
    response.headers.set("content-security-policy", scriptPolicy(nonce));
    return response;
  });
