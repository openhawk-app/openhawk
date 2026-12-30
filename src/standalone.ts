import { openhawkWorker } from "./server.ts";
import { cloudflareEventQuery } from "./stacks/cloudflare/event-query.ts";
import { cloudflareLake } from "./stacks/cloudflare/lake.ts";
import { accessIdentity } from "./stacks/standalone/identity.ts";

const worker = openhawkWorker(
  cloudflareLake,
  accessIdentity(cloudflareEventQuery),
  cloudflareEventQuery,
);
export default worker.entry;
export const { BasinFold: BasinFoldOnD1 } = worker;
