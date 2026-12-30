export const CLOCK_ERROR = "clock_error_minutes";

const STEP_MINUTES = 5;
export const MINUTE_MS = 60_000;

export const clockCorrectionMs = (errorMinutes: number): number =>
  Math.round(errorMinutes / STEP_MINUTES) * STEP_MINUTES * MINUTE_MS;

export const isSameClock = (left: number, right: number): boolean =>
  Math.abs(left - right) < STEP_MINUTES / 2;

export const clockJumpMs = (errorMinutes: number, usual: number): number =>
  isSameClock(errorMinutes, usual)
    ? clockCorrectionMs(errorMinutes) - clockCorrectionMs(usual)
    : 0;
