import { describe, expect, test } from 'bun:test';
import { contextNudgeLevelOf, firstContextNudgeTokens } from '../modules/claude/contextNudgeLevels';
import { createRunWatch } from '../modules/claude/runWatch';
import type { RunWatchSettings } from '../modules/claude/runWatch';

const DEFAULT_LEVELS = [300_000, 500_000];
const DEFAULT_EVERY_TOKENS = 100_000;

const watchOf = (overrides: Partial<RunWatchSettings> = {}) => {
  const nudges: Array<unknown> = [];
  const watch = createRunWatch(
    {
      runNudgeMs: 0,
      stallMs: 0,
      contextNudgeLevels: DEFAULT_LEVELS,
      contextNudgeEveryTokens: DEFAULT_EVERY_TOKENS,
      contextNudgedLevel: null,
      ...overrides,
    },
    { nudge: (nudge) => nudges.push(nudge), stall: () => undefined },
  );
  return { watch, nudges };
};

const nudgesAt = (...levels: Array<number>) =>
  levels.map((level, position) => ({ kind: 'context', level, repeat: position > 0 }));

describe('High: a lead that drifts over the context limit across short runs is never nudged', () => {
  test('the level of a context is the highest listed size it reached, then every step after the last', () => {
    const cases: Array<[number, Array<number>, number, number | null]> = [
      [299_999, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, null],
      [300_000, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, 300_000],
      [499_999, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, 300_000],
      [500_000, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, 500_000],
      [599_999, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, 500_000],
      [707_900, DEFAULT_LEVELS, DEFAULT_EVERY_TOKENS, 700_000],
      [900_000, DEFAULT_LEVELS, 0, 500_000],
      [450_000, [100_000, 200_000, 450_000], 0, 450_000],
      [199_999, [100_000, 200_000, 450_000], 0, 100_000],
      [10_000_000, [], DEFAULT_EVERY_TOKENS, null],
      [10_000_000, [], 0, null],
      [260_000, [50_000], 70_000, 260_000],
      [259_999, [50_000], 70_000, 190_000],
    ];
    for (const [tokens, levels, every, expected] of cases) {
      expect([tokens, levels, every, contextNudgeLevelOf(tokens, levels, every)]).toEqual([
        tokens,
        levels,
        every,
        expected,
      ]);
    }
  });

  test('a session is over the limit at the first listed size, and never with no sizes', () => {
    expect(firstContextNudgeTokens([300_000, 500_000])).toBe(300_000);
    expect(firstContextNudgeTokens([])).toBe(0);
  });

  test('a session growing in small steps is nudged once at each of 300k, 500k, 600k and 700k', () => {
    const { watch, nudges } = watchOf();
    for (let tokens = 10_000; tokens <= 750_000; tokens += 10_000) watch.context(tokens);
    expect(nudges).toEqual(nudgesAt(300_000, 500_000, 600_000, 700_000));
    watch.stop();
  });

  test('a later run that starts in a level it was nudged at is not nudged again, and is nudged at the next', () => {
    const { watch, nudges } = watchOf({ contextNudgedLevel: 300_000 });
    watch.context(560_000);
    watch.context(570_000);
    expect(nudges).toEqual([{ kind: 'context', level: 500_000, repeat: true }]);
    watch.stop();
    const resumed = watchOf({ contextNudgedLevel: 500_000 });
    resumed.watch.context(560_000);
    resumed.watch.context(599_999);
    expect(resumed.nudges).toEqual([]);
    resumed.watch.stop();
  });

  test('a session first seen at 707k is nudged once, at its own level', () => {
    const { watch, nudges } = watchOf();
    watch.context(707_900);
    watch.context(708_000);
    expect(nudges).toEqual([{ kind: 'context', level: 700_000, repeat: false }]);
    watch.stop();
  });

  test('a session starting under the first level is not nudged until it reaches it', () => {
    const { watch, nudges } = watchOf();
    watch.context(45_000);
    watch.context(299_999);
    expect(nudges).toEqual([]);
    watch.stop();
  });

  test('"Then every" of 0 stops after the last listed size', () => {
    const { watch, nudges } = watchOf({ contextNudgeEveryTokens: 0 });
    watch.context(900_000);
    watch.context(2_000_000);
    expect(nudges).toEqual([{ kind: 'context', level: 500_000, repeat: false }]);
    watch.stop();
  });

  test('an empty list turns every nudge off', () => {
    const { watch, nudges } = watchOf({ contextNudgeLevels: [] });
    watch.context(300_000);
    watch.context(900_000);
    expect(nudges).toEqual([]);
    watch.stop();
  });
});
