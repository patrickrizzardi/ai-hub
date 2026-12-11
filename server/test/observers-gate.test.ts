import { describe, expect, test } from 'bun:test';
import { lookGateOf } from '../modules/observers/lookGate';
import type { ObserverKey } from '../modules/observers/store';

const KEY: ObserverKey = { userId: 1, observerAgentId: 2, rootSessionId: 'root-a' };
const OTHER_TREE: ObserverKey = { ...KEY, rootSessionId: 'root-b' };

const gated = (): { release: () => void; promise: Promise<void> } => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { release: resolve, promise };
};

describe('the observer look gate', () => {
  // High tier (a state machine). Bug caught: a stored row during a look queuing a second look per
  // row, or being lost: three rows arriving while one look runs must make exactly one follow-up.
  test('rows arriving during a look make exactly one follow-up look', async () => {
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

  // High tier. Bug caught: a look sent while the observer session is still running (two runs of one
  // observer in flight), or a busy observer's pending rows dropped instead of picked up when it settles.
  test('waits while the observer is busy and looks once it settles, with no backlog', async () => {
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

  // High tier. Bug caught: one tree's look blocking or consuming another tree's, which would give
  // one observer session two trees' feeds.
  test('keeps a state per observer and tree', async () => {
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

  // High tier. Bug caught: a failed look leaving the key stuck as "looking", so the observer never looks again.
  test('a failed look is reported and the next row looks again', async () => {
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
