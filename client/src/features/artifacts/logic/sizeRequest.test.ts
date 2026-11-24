import { expect, test } from 'bun:test';

import { askUntilAnswered, SIZE_REQUEST_DELAYS_MS } from './sizeRequest';

/** A clock the test turns by hand: what was scheduled, run in delay order. */
const manualClock = (): {
  readonly schedule: (run: () => void, delayMs: number) => unknown;
  readonly unschedule: (timer: never) => void;
  readonly runAll: (beforeEach?: () => void) => void;
} => {
  const pending: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
  return {
    schedule: (run, delayMs) => {
      const entry = { run, delayMs, cancelled: false };
      pending.push(entry);
      return entry;
    },
    unschedule: (timer) => {
      (timer as { cancelled: boolean }).cancelled = true;
    },
    runAll: (beforeEach) => {
      for (const entry of [...pending].sort((a, b) => a.delayMs - b.delayMs)) {
        beforeEach?.();
        if (!entry.cancelled) {
          entry.run();
        }
      }
    },
  };
};

// Bug: the page's single load-time size report was lost (the hub's listener not attached yet, or a
// message dropped), and nothing asked again, so the frame stayed at its 1 px probe height for good.
// Tier: High (the frame's height is how any HTML page is shown at all).
test('the hub asks again until the first answer, and no more times than the schedule allows', () => {
  const clock = manualClock();
  let asked = 0;
  askUntilAnswered({ ask: () => (asked += 1), answered: () => false, ...clock });
  clock.runAll();
  expect(asked).toBe(SIZE_REQUEST_DELAYS_MS.length);
});

test('it stops asking once the page has answered', () => {
  const clock = manualClock();
  let asked = 0;
  let answers = 0;
  askUntilAnswered({
    ask: () => {
      asked += 1;
      answers += 1;
    },
    answered: () => answers > 0,
    ...clock,
  });
  clock.runAll();
  expect(asked).toBe(1);
});

test('a cancelled request asks no more', () => {
  const clock = manualClock();
  let asked = 0;
  const cancel = askUntilAnswered({ ask: () => (asked += 1), answered: () => false, ...clock });
  cancel();
  clock.runAll();
  expect(asked).toBe(0);
});
