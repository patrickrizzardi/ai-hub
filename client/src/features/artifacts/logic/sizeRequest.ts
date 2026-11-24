/*
 * A page reports its size on its own at load, once. A report lost to a race (the hub's listener not
 * attached yet, a message dropped on the way) is never repeated by a page that rewrites itself, so
 * its frame would stay at the probe height. The hub therefore also asks: when the frame loads, and
 * again at growing intervals until the first answer arrives. The wait is bounded: a page that never
 * answers (no reporter running in it) is asked SIZE_REQUEST_DELAYS_MS.length times and then left.
 */
export const SIZE_REQUEST_DELAYS_MS: ReadonlyArray<number> = [0, 100, 300, 700, 1500, 3000];

/**
 * Calls `ask` once per delay, each counted from the start, and stops at the first moment
 * `answered()` is true or the returned function is called. The first ask is made at once, not
 * after the first delay. O(delays) time and memory.
 */
export const askUntilAnswered = ({
  ask,
  answered,
  delaysMs = SIZE_REQUEST_DELAYS_MS,
  schedule = setTimeout,
  unschedule = clearTimeout,
}: {
  readonly ask: () => void;
  readonly answered: () => boolean;
  readonly delaysMs?: ReadonlyArray<number>;
  readonly schedule?: (run: () => void, delayMs: number) => unknown;
  readonly unschedule?: (timer: never) => void;
}): (() => void) => {
  const timers: Array<unknown> = [];
  let stopped = false;
  const askIfStillNeeded = (): void => {
    if (!stopped && !answered()) {
      ask();
    }
  };
  for (const delayMs of delaysMs) {
    timers.push(schedule(askIfStillNeeded, delayMs));
  }
  return (): void => {
    stopped = true;
    for (const timer of timers) {
      unschedule(timer as never);
    }
  };
};
