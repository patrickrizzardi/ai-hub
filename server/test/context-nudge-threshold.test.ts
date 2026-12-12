import { describe, expect, test } from 'bun:test';
import { CONTEXT_NUDGE_START_MARGIN_RATIO, createRunWatch } from '../modules/claude/runWatch';
import type { RunWatchSettings } from '../modules/claude/runWatch';

/*
 * The context nudge's threshold (modules/claude/runWatch.ts) against the size a run starts at.
 * Medium tier (a hub behaviour with one contract). Bug caught: a successor loaded with its chain's
 * conversation at or near the nudge size was nudged on its first turn, handed off, and its
 * successor was nudged again, so a chain of idle sessions burned context on hand-offs alone.
 */

const NUDGE_TOKENS = 1000;
const MARGIN_TOKENS = NUDGE_TOKENS * CONTEXT_NUDGE_START_MARGIN_RATIO;

const watchOf = (overrides: Partial<RunWatchSettings> = {}) => {
  const nudges: Array<string> = [];
  const watch = createRunWatch(
    {
      runNudgeMs: 0,
      stallMs: 0,
      contextNudgeTokens: NUDGE_TOKENS,
      contextNudged: false,
      ...overrides,
    },
    { nudge: (kind) => nudges.push(kind), stall: () => undefined },
  );
  return { watch, nudges };
};

describe('the context nudge threshold', () => {
  test('a session starting at or over 90% of the nudge size is not nudged at its first turn and is nudged after growing by 10% of the nudge size', () => {
    for (const startTokens of [NUDGE_TOKENS - MARGIN_TOKENS, NUDGE_TOKENS, 3 * NUDGE_TOKENS]) {
      const { watch, nudges } = watchOf();
      watch.context(startTokens);
      expect(nudges).toEqual([]);
      watch.context(startTokens + MARGIN_TOKENS - 1);
      expect(nudges).toEqual([]);
      watch.context(startTokens + MARGIN_TOKENS);
      expect(nudges).toEqual(['context']);
      watch.stop();
    }
  });

  test('a session starting small is nudged at the configured size exactly', () => {
    const { watch, nudges } = watchOf();
    watch.context(NUDGE_TOKENS - MARGIN_TOKENS - 1);
    watch.context(NUDGE_TOKENS - 1);
    expect(nudges).toEqual([]);
    watch.context(NUDGE_TOKENS);
    expect(nudges).toEqual(['context']);
    watch.stop();
  });

  test('the nudge fires at most once per session', () => {
    const { watch, nudges } = watchOf();
    watch.context(100);
    watch.context(NUDGE_TOKENS);
    watch.context(NUDGE_TOKENS * 2);
    expect(nudges).toEqual(['context']);
    watch.stop();
    const resumed = watchOf({ contextNudged: true });
    resumed.watch.context(100);
    resumed.watch.context(NUDGE_TOKENS * 5);
    expect(resumed.nudges).toEqual([]);
    resumed.watch.stop();
  });
});
