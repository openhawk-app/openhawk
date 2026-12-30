import type { Layer } from "effect";

import type { Respond, Services } from "../client/api/request.ts";
import { answeredBy } from "../client/api/request.ts";

export const pagesApi = (
  page: Request,
  answer: Respond,
): Layer.Layer<Services> => answeredBy(new URL(page.url).origin, answer);
