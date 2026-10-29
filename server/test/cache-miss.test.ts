import { describe, expect, test } from 'bun:test';
import { cacheMissNotice, judgeRequest } from '../modules/claude/cacheMiss';
import type {
  CurrentRequest,
  Earlier,
  MissVerdict,
  PriorRequest,
} from '../modules/claude/cacheMiss';

/*
 * The prompt-cache miss detector (modules/claude/cacheMiss.ts) as a pure function: High tier (a
 * rule that decides what is an alarm), so a table of its cases at their edges. The numbers are the
 * cache spike's: before the transcript fix a resume read 3,616 tokens where 4,156 were cached; a
 * clean resume reads everything; switching to haiku and back missed 58 and 72 tokens.
 *
 * Past the usual count of one test on purpose: the notice text is a second contract (one notice
 * summing every alarmed request of a run, numbers and the session only), tested once.
 */

const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-4-5';
const T0 = new Date('2026-10-29T06:00:00.000Z');
const later = (ms: number): Date => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

// A previous request that read 4,029 and wrote 127 tokens: 4,156 cached, written for 1 hour.
const prior = (extra: Partial<PriorRequest> = {}): PriorRequest => ({
  at: T0,
  cliVersion: '2.1.312',
  cacheReadTokens: 4029,
  cacheCreationTokens: 127,
  cacheCreation5mTokens: 0,
  cacheCreation1hTokens: 127,
  ...extra,
});

const now = (extra: Partial<CurrentRequest> = {}): CurrentRequest => ({
  at: later(2 * MINUTE),
  model: SONNET,
  cliVersion: '2.1.312',
  cacheReadTokens: 4156,
  compacted: false,
  ...extra,
});

const sonnetBefore: Earlier = { latestModel: SONNET, sameModel: prior() };

const verdict = (
  missTokens: number | null,
  missExpected: MissVerdict['missExpected'],
  missAlarm: boolean,
): MissVerdict => ({ missTokens, missExpected, missAlarm });

describe('the miss verdict on one request', () => {
  // High tier. Bug caught: a miss the transcript reorder causes not raised; an expected miss (the
  // session's first request, a model switch either way, an expired cache, a new CLI, a
  // compaction) raised as an alarm; the threshold off by one; 0 not turning the alarm off; or the
  // miss counted against the wrong earlier request.
  test.each<[string, CurrentRequest, Earlier, number, MissVerdict]>([
    [
      "the session's first request",
      now(),
      { latestModel: null, sameModel: null },
      128,
      verdict(null, 'firstRequest', false),
    ],
    ['a clean resume reads everything cached', now(), sonnetBefore, 128, verdict(0, null, false)],
    [
      'a resume that reads more than was cached',
      now({ cacheReadTokens: 4564 }),
      sonnetBefore,
      128,
      verdict(0, null, false),
    ],
    [
      'the reorder miss: 3,616 read of 4,156',
      now({ cacheReadTokens: 3616 }),
      sonnetBefore,
      128,
      verdict(540, null, true),
    ],
    [
      'a miss of exactly the threshold',
      now({ cacheReadTokens: 4156 - 128 }),
      sonnetBefore,
      128,
      verdict(128, null, false),
    ],
    [
      'a miss one over the threshold',
      now({ cacheReadTokens: 4156 - 129 }),
      sonnetBefore,
      128,
      verdict(129, null, true),
    ],
    [
      'the reorder miss with the setting at 0',
      now({ cacheReadTokens: 3616 }),
      sonnetBefore,
      0,
      verdict(540, null, false),
    ],
    [
      'the first request on haiku after sonnet',
      now({ model: HAIKU, cacheReadTokens: 0 }),
      { latestModel: SONNET, sameModel: null },
      128,
      verdict(null, 'modelChanged', false),
    ],
    [
      'back on sonnet after haiku, counted against the last sonnet request',
      now({ cacheReadTokens: 4156 - 72 }),
      { latestModel: HAIKU, sameModel: prior() },
      128,
      verdict(72, 'modelChanged', false),
    ],
    [
      'back on sonnet after a long haiku stretch that lost the old entries',
      now({ cacheReadTokens: 900 }),
      { latestModel: HAIKU, sameModel: prior() },
      128,
      verdict(3256, 'modelChanged', false),
    ],
    [
      'past the 1-hour time to live',
      now({ at: later(61 * MINUTE), cacheReadTokens: 0 }),
      sonnetBefore,
      128,
      verdict(4156, 'cacheExpired', false),
    ],
    [
      'just inside the 1-hour time to live',
      now({ at: later(60 * MINUTE), cacheReadTokens: 0 }),
      sonnetBefore,
      128,
      verdict(4156, null, true),
    ],
    [
      'past 5 minutes after a request that wrote only 5-minute entries',
      now({ at: later(6 * MINUTE), cacheReadTokens: 0 }),
      {
        latestModel: SONNET,
        sameModel: prior({ cacheCreation5mTokens: 127, cacheCreation1hTokens: 0 }),
      },
      128,
      verdict(4156, 'cacheExpired', false),
    ],
    [
      'a different CLI version',
      now({ cliVersion: '2.1.313', cacheReadTokens: 0 }),
      sonnetBefore,
      128,
      verdict(4156, 'cliChanged', false),
    ],
    [
      'a compaction since the previous request',
      now({ compacted: true, cacheReadTokens: 2000 }),
      sonnetBefore,
      128,
      verdict(2156, 'compacted', false),
    ],
  ])('%s', (_name, current, earlier, threshold, expected) => {
    expect(judgeRequest(current, earlier, threshold)).toEqual(expected);
  });
});

describe("the run's cache-miss notice", () => {
  // High tier (what the session is told). Bug caught: a notice per alarmed request instead of one
  // per run, numbers that do not add up to what was cached and read, or no notice for a run whose
  // requests all read cleanly that still sends one.
  test('is one notice for the first alarm with the rest summed, and none without alarms', () => {
    const session = crypto.randomUUID();
    expect(cacheMissNotice(session, [])).toBeNull();
    expect(
      cacheMissNotice(session, [
        { requestIndex: 0, model: SONNET, cached: 4156, read: 3616, missTokens: 540 },
        { requestIndex: 3, model: SONNET, cached: 5000, read: 4000, missTokens: 1000 },
        { requestIndex: 4, model: SONNET, cached: 5200, read: 5000, missTokens: 200 },
      ]),
    ).toEqual({
      type: 'turnNotice',
      kind: 'cacheMiss',
      requestedModel: null,
      actualModel: SONNET,
      message: `The prompt cache missed 540 tokens in session ${session}: request 1 of this run read 3,616 of the 4,156 tokens cached before it, and nothing explains the miss, so the rest was sent again at the full input price. 2 more requests of this run missed 1,200 tokens more.`,
    });
  });
});
