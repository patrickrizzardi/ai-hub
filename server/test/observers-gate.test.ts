import { describe, expect, test } from 'bun:test';
import { WORDS_LOOK_INTERVAL_MS, lookGateOf } from '../modules/observers/lookGate';
import type { LookClock } from '../modules/observers/lookGate';
import type { ObserverKey } from '../modules/observers/store';

const KEY: ObserverKey = { userId: 1, observerAgentId: 2, rootSessionId: 'root-a' };
const OTHER_TREE: ObserverKey = { ...KEY, rootSessionId: 'root-b' };

const gated = (): { release: () => void; promise: Promise<void> } => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { release: resolve, promise };
};

describe('the observer look gate', () => {
  test('rows arriving during a look make exactly one follow-up look [High] catches a stored row during a look queuing a second look per row, or being lost', async () => {
    const first = gated();
    const looks: Array<string> = [];
    const gate = lookGateOf(
      async (key) => {
        looks.push(key.rootSessionId);
        if (looks.length === 1) await first.promise;
      },
      async () => false,
    );
    const running = gate.fire(KEY);
    await gate.fire(KEY);
    await gate.fire(KEY);
    await gate.fire(KEY);
    expect(looks).toEqual(['root-a']);
    first.release();
    await running;
    expect(looks).toEqual(['root-a', 'root-a']);
  });

  test("waits while the observer is busy and looks once it settles, with no backlog [High] catches a look sent while the observer session is still running, or a busy observer's pending rows dropped instead of picked up when it settles", async () => {
    let busy = true;
    const looks: Array<number> = [];
    const gate = lookGateOf(
      async () => {
        looks.push(looks.length);
      },
      async () => busy,
    );
    await gate.fire(KEY);
    await gate.fire(KEY);
    await gate.fire(KEY);
    expect(looks).toEqual([]);
    busy = false;
    await gate.resumeIfWaiting(KEY);
    expect(looks).toEqual([0]);
    await gate.resumeIfWaiting(KEY);
    expect(looks).toEqual([0]);
  });

  test("keeps a state per observer and tree [High] catches one tree's look blocking or consuming another tree's", async () => {
    const looks: Array<string> = [];
    const gate = lookGateOf(
      async (key) => {
        looks.push(key.rootSessionId);
      },
      async () => false,
    );
    await Promise.all([gate.fire(KEY), gate.fire(OTHER_TREE)]);
    expect(looks.toSorted()).toEqual(['root-a', 'root-b']);
  });

  test('a failed look is reported and the next row looks again [High] catches a failed look leaving the key stuck as "looking", so the observer never looks again', async () => {
    let attempts = 0;
    const gate = lookGateOf(
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('send failed');
      },
      async () => false,
    );
    await expect(gate.fire(KEY)).rejects.toThrow('send failed');
    await gate.fire(KEY);
    expect(attempts).toBe(2);
  });
});

interface FakeClock extends LookClock {
  advance: (ms: number) => void;
}

const fakeClock = (): FakeClock => {
  let now = 1_000;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 0;
  return {
    now: () => now,
    after: (delayMs, run) => {
      const id = (nextId += 1);
      timers.set(id, { at: now + delayMs, run });
      return () => timers.delete(id);
    },
    advance: (ms) => {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
  };
};

const flush = async (): Promise<void> => {
  await Bun.sleep(5);
};

describe('the observer look rate while words are stored', () => {
  test('words stored inside 3 minutes cause one look in that window, and one catch-up look when it ends [High] catches a look per stored message, or the messages stored inside the window never looked at', async () => {
    const clock = fakeClock();
    const looks: Array<number> = [];
    const gate = lookGateOf(
      async () => {
        looks.push(clock.now());
      },
      async () => false,
      clock,
    );
    await gate.fireWhenWordsStored(KEY);
    for (let stored = 0; stored < 20; stored += 1) {
      clock.advance(WORDS_LOOK_INTERVAL_MS / 40);
      await gate.fireWhenWordsStored(KEY);
    }
    await flush();
    expect(looks).toHaveLength(1);
    clock.advance(WORDS_LOOK_INTERVAL_MS);
    await flush();
    expect(looks).toHaveLength(2);
    clock.advance(10 * WORDS_LOOK_INTERVAL_MS);
    await flush();
    expect(looks).toHaveLength(2);
  });

  test('a turn that settles looks at once, whatever the window, and the delayed look is not repeated [High] catches the settled turn waiting out the window, or a second look for words the settle look already covered', async () => {
    const clock = fakeClock();
    let looks = 0;
    const gate = lookGateOf(
      async () => {
        looks += 1;
      },
      async () => false,
      clock,
    );
    await gate.fireWhenWordsStored(KEY);
    clock.advance(1_000);
    await gate.fireWhenWordsStored(KEY);
    expect(looks).toBe(1);
    await gate.fire(KEY);
    expect(looks).toBe(2);
    clock.advance(2 * WORDS_LOOK_INTERVAL_MS);
    await flush();
    expect(looks).toBe(2);
  });

  test('an observer settling does not cut the window short [High] catches the observer finishing its run looking again at once for words stored inside the window, a look per observer run', async () => {
    const clock = fakeClock();
    let looks = 0;
    const gate = lookGateOf(
      async () => {
        looks += 1;
      },
      async () => false,
      clock,
    );
    await gate.fireWhenWordsStored(KEY);
    await gate.fireWhenWordsStored(KEY);
    await gate.resumeIfWaiting(KEY);
    expect(looks).toBe(1);
  });

  test("keeps a window per observer and tree [High] catches one tree's recent look delaying another tree's first look", async () => {
    const clock = fakeClock();
    const looks: Array<string> = [];
    const gate = lookGateOf(
      async (key) => {
        looks.push(key.rootSessionId);
      },
      async () => false,
      clock,
    );
    await gate.fireWhenWordsStored(KEY);
    await gate.fireWhenWordsStored(OTHER_TREE);
    expect(looks).toEqual(['root-a', 'root-b']);
  });
});
