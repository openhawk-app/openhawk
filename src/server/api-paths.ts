import {
  CAPTURE_PATHS,
  CAPTURE_V1_PATHS,
  FLAGS_PATHS,
  DECIDE_PATHS,
} from "./ingest/sdk-paths.ts";

const firstSegment = (pathname: string): string =>
  pathname.split("/").at(1) ?? "";

const API_SEGMENTS: ReadonlySet<string> = new Set([
  ...[
    ...CAPTURE_PATHS,
    ...CAPTURE_V1_PATHS,
    ...FLAGS_PATHS,
    ...DECIDE_PATHS,
  ].map((path) => firstSegment(path)),
  "api",
  "array",
  "static",
]);

export const servedByApi = (pathname: string): boolean =>
  API_SEGMENTS.has(firstSegment(pathname));
