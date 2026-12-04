/**
 * Photoshop's opacity keys, pure: 1 = 10% … 9 = 90%, 0 = 100%; a second
 * digit typed within the window gives the exact percent (4 then 5 = 45%, 0
 * then 5 = 5%). The caller keeps one buffer per opacity the keys can reach.
 */
export interface DigitBuffer {
  /** the digit waiting for its second, '' when the last number is complete */
  buffer: string;
  ts: number;
}

export const DIGIT_WINDOW_MS = 1000;

/** Feeds one digit (0..9) to `state` at time `now`, and returns the percent it asks for. */
export function typedPercent(state: DigitBuffer, digit: number, now: number, windowMs = DIGIT_WINDOW_MS): number {
  const pending = now - state.ts <= windowMs ? state.buffer : '';
  let value: number;
  if (pending !== '') {
    value = Number(pending + digit);
    state.buffer = '';
  } else {
    value = digit === 0 ? 100 : digit * 10;
    state.buffer = String(digit);
  }
  state.ts = now;
  return value;
}
