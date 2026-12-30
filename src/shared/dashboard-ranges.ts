const HOURS = {
  "1h": { count: 1, bucket: "minute" },
  "24h": { count: 24, bucket: "hour" },
} as const;
const BUCKET_MS = { hour: 3_600_000, minute: 60_000 } as const;

export type HourSpan = keyof typeof HOURS;
export type Span = number | HourSpan;
type TimeBucket = keyof typeof BUCKET_MS;
export type Bucket = "day" | TimeBucket;

export const RANGES = ["1h", "24h", 7, 30, 90] as const;
export type Range = (typeof RANGES)[number];
export const DEFAULT_RANGE: Range = 30;

export const DATE_FROM = {
  "1h": "-1h",
  "24h": "-24h",
  7: "-7d",
  30: "-30d",
  90: "-90d",
} as const satisfies Readonly<Record<Range, string>>;

export const isHours = (span: Span): span is HourSpan =>
  typeof span === "string";

export const bucketOf = (span: Span): Bucket =>
  isHours(span) ? HOURS[span].bucket : "day";

export const dateFromOf = (span: Span) =>
  isHours(span) ? DATE_FROM[span] : (`-${span}d` as const);

export const hourSpanOf = (
  dateFrom: string | null | undefined,
): HourSpan | undefined =>
  RANGES.filter((range) => isHours(range)).find(
    (range) => dateFrom === DATE_FROM[range],
  );

export const hoursBefore = (now: number, span: HourSpan): number =>
  now - HOURS[span].count * BUCKET_MS.hour;

export const bucketStarts = (
  from: number,
  to: number,
  bucket: TimeBucket,
): readonly string[] => {
  const step = BUCKET_MS[bucket];
  const first = Math.floor(from / step);
  return Array.from(
    { length: Math.floor(to / step) - first + 1 },
    (_unused, at) =>
      `${new Date((first + at) * step).toISOString().slice(0, 19)}Z`,
  );
};

export const bucketsIn = (span: HourSpan, now: number): readonly string[] =>
  bucketStarts(hoursBefore(now, span), now, HOURS[span].bucket);
