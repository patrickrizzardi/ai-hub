import type { Clock } from '../modules/services/keeper';

export type FakeClock = Clock & {
  advance: (ms: number, order?: { lateFirst: boolean }) => void;
  // resolves once a timer of exactly `ms` is set (at once when one is pending): how a test waits
  // for the services module to reach a wait it times on this clock, a health poll's sleep say
  whenSet: (ms: number) => Promise<void>;
};

/*
 * A clock, at `start` ms since the epoch (0 unless given), whose timers run only when the test
 * moves it forward, each at its own time: the clock
 * reads a timer's own moment while it runs, and a timer one sets that falls due in the same move
 * runs too. `lateFirst` runs the due timers latest first, standing for timers delivered out of
 * order after the event loop stalled.
 */
export const fakeClock = (start = 0): FakeClock => {
  let now = start;
  const timers = new Map<number, { at: number; ms: number; run: () => void }>();
  const waiting: Array<{ ms: number; resolve: () => void }> = [];
  let next = 1;
  return {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, ms, run });
      for (const waiter of waiting.filter((one) => one.ms === ms)) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve();
      }
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as unknown as number);
    },
    advance: (ms, order = { lateFirst: false }) => {
      const end = now + ms;
      const sign = order.lateFirst ? -1 : 1;
      for (;;) {
        const [due] = [...timers]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => sign * (a[1].at - b[1].at) || a[0] - b[0]);
        if (due === undefined) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].run();
      }
      now = end;
    },
    whenSet: async (ms) =>
      new Promise((resolve) => {
        if ([...timers.values()].some((timer) => timer.ms === ms)) resolve();
        else waiting.push({ ms, resolve });
      }),
  };
};
