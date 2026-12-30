import type { HourSpan, Span } from "./dashboard-ranges.ts";
import { isHours } from "./dashboard-ranges.ts";

export const recordingsByDay = (days: number): string =>
  `select toDate(first_timestamp) as day, count() as value
from session_recordings
where first_timestamp >= today() - interval ${days} day
group by day
order by day`;

const recordingsInHours = (start: string, hours: number): string =>
  `select ${start}(toTimeZone(first_timestamp, 'UTC')) as day, count() as value
from session_recordings
where first_timestamp >= now() - interval ${hours} hour and first_timestamp <= now()
group by day
order by day`;

const BY_HOURS: Readonly<Record<HourSpan, string>> = {
  "1h": recordingsInHours("toStartOfMinute", 1),
  "24h": recordingsInHours("toStartOfHour", 24),
};

export const recordingsIn = (span: Span): string =>
  isHours(span) ? BY_HOURS[span] : recordingsByDay(span);

// Never execute supplied text on Postgres.
export const recordingWindow = (text: string): Span | undefined => {
  const sent = text.trim();
  if (sent === BY_HOURS["1h"]) {
    return "1h";
  }
  if (sent === BY_HOURS["24h"]) {
    return "24h";
  }
  const days = Number(
    /interval (?<days>\d{1,3}) day\b/u.exec(text)?.groups?.["days"],
  );
  return days >= 1 && days <= 365 && sent === recordingsByDay(days)
    ? days
    : undefined;
};
