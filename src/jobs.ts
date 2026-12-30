export const JOBS = {
  processing: { everyMinutes: 1 },
  housekeeping: { everyMinutes: 15 },
} as const;

export type Job = keyof typeof JOBS;
