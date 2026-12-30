import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { Job } from "./jobs.ts";

export interface Firing {
  readonly job: Job;
  readonly at: string;
}

export interface JobsUnderTest {
  readonly fired: (
    from: Date,
    minutes: number,
  ) => Effect.Effect<readonly Firing[]>;
}

const byTime = (left: Firing, right: Firing) =>
  left.at === right.at
    ? left.job.localeCompare(right.job)
    : left.at.localeCompare(right.at);

const everyMinute = (from: string, minutes: number): Firing[] =>
  Array.from({ length: minutes }, (_item, index) => ({
    job: "processing",
    at: new Date(Date.parse(from) + index * 60_000).toISOString(),
  }));

const housekeepingAt = (times: readonly string[]): Firing[] =>
  times.map((at) => ({ job: "housekeeping", at }));

export const jobsContract = (under: JobsUnderTest) => {
  const expectFirings = (
    from: string,
    minutes: number,
    housekeeping: readonly string[],
  ) =>
    Effect.map(under.fired(new Date(from), minutes), (firings) => {
      expect(firings.toSorted(byTime)).toEqual(
        [
          ...everyMinute(from, minutes),
          ...housekeepingAt(housekeeping),
        ].toSorted(byTime),
      );
    });

  it.effect(
    "runs processing every minute and housekeeping every quarter hour, at its slot",
    () =>
      expectFirings("2026-12-20T10:00:00.000Z", 60, [
        "2026-12-20T10:00:00.000Z",
        "2026-12-20T10:15:00.000Z",
        "2026-12-20T10:30:00.000Z",
        "2026-12-20T10:45:00.000Z",
      ]),
  );

  it.effect("waits for the next quarter hour when started between slots", () =>
    expectFirings("2026-12-20T10:07:00.000Z", 40, [
      "2026-12-20T10:15:00.000Z",
      "2026-12-20T10:30:00.000Z",
      "2026-12-20T10:45:00.000Z",
    ]),
  );

  it.effect("keeps the schedule across midnight and a month end", () =>
    expectFirings("2026-12-31T23:50:00.000Z", 20, ["2027-01-01T00:00:00.000Z"]),
  );
};
