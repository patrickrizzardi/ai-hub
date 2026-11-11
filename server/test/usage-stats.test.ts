import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import {
  newSession,
  newTask,
  run,
  spend,
  sql,
  verify,
  weekly,
  newWorld as worldOf,
} from './usageWorld';
import type { World } from './usageWorld';

/*
 * The Usage page's figures (modules/usageStats, shared/validation/UsageStats.ts) against a scratch
 * database: the ranges, the token formula, the reviewer figures, the tiles, the plan-limit pace and
 * the weekly chart through the module at a fixed time; then the three endpoints through the real
 * HTTP layer (harness.ts), at the real time, with the cross-user checks.
 *
 * High tier: every share of the weekly limit on the page is these sums, and a range or a reviewer
 * figure that is off reads as a true number.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A Wednesday; the weekly window resets the Monday after, so it began the Monday before.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const RESETS = new Date('2026-11-16T00:00:00.000Z');
const WEEK_START = new Date('2026-11-09T00:00:00.000Z');

const at = (iso: string): Date => new Date(iso);
const before = (date: Date, ms: number): Date => new Date(date.getTime() - ms);

const newWorld = async (): Promise<World> => worldOf(h);

const bounds = async (world: World, range: UsageRangeName, tz = 'UTC', now = NOW) => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(world.accountId, range, tz, now);
};

const rows = async (world: World, range: UsageRangeName = 'week') => {
  const { agentUsageRows } = await import('../modules/usageStats/agents');
  return agentUsageRows(world.userId, await bounds(world, range));
};

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

describe('ranges', () => {
  /*
   * Bug caught, one per case: the week taken from an older report than the newest, or from now;
   * a stale reset leaving the week in the past (rows of this week counted nowhere); no week at all
   * without a report; last week or its comparison off by a week; today taken as UTC midnight, or
   * its comparison shifted by a clock change's extra hour; all time given a start or a comparison.
   */
  const cases: Array<{
    name: string;
    range: UsageRangeName;
    tz?: string;
    now?: Date;
    build: (world: World) => Promise<void>;
    from: string | null;
    to: string;
    previous: { from: string; to: string } | null;
  }> = [
    {
      name: "week starts 7 days before the newest weekly report's reset",
      range: 'week',
      build: async (w) => {
        await weekly(w, before(NOW, 3 * DAY), at('2026-11-14T00:00:00.000Z'));
        await weekly(w, before(NOW, HOUR), RESETS);
      },
      from: '2026-11-09T00:00:00.000Z',
      to: NOW.toISOString(),
      previous: { from: '2026-11-02T00:00:00.000Z', to: '2026-11-04T16:00:00.000Z' },
    },
    {
      name: 'a reset already past rolls the week forward by whole weeks',
      range: 'week',
      build: async (w) => weekly(w, at('2026-11-01T12:00:00.000Z'), at('2026-11-02T00:00:00.000Z')),
      from: '2026-11-09T00:00:00.000Z',
      to: NOW.toISOString(),
      previous: { from: '2026-11-02T00:00:00.000Z', to: '2026-11-04T16:00:00.000Z' },
    },
    {
      name: 'with no weekly report the week is the last 7 days',
      range: 'week',
      build: async () => Promise.resolve(),
      from: '2026-11-04T16:00:00.000Z',
      to: NOW.toISOString(),
      previous: { from: '2026-10-28T16:00:00.000Z', to: '2026-11-04T16:00:00.000Z' },
    },
    {
      name: 'last is the 7 days before the week, compared with the 7 before that',
      range: 'last',
      build: async (w) => weekly(w, before(NOW, HOUR), RESETS),
      from: '2026-11-02T00:00:00.000Z',
      to: WEEK_START.toISOString(),
      previous: { from: '2026-10-26T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z' },
    },
    {
      // New York left summer time at 02:00 on 1 November: yesterday's midnight was UTC-4
      name: 'today starts at local midnight and compares with yesterday across a clock change',
      range: 'today',
      tz: 'America/New_York',
      now: at('2026-11-02T15:00:00.000Z'),
      build: async () => Promise.resolve(),
      from: '2026-11-02T05:00:00.000Z',
      to: '2026-11-02T15:00:00.000Z',
      previous: { from: '2026-11-01T04:00:00.000Z', to: '2026-11-01T15:00:00.000Z' },
    },
    {
      name: 'all has no start and nothing to compare with',
      range: 'all',
      build: async () => Promise.resolve(),
      from: null,
      to: NOW.toISOString(),
      previous: null,
    },
  ];

  for (const c of cases) {
    test(c.name, async () => {
      const world = await newWorld();
      await c.build(world);
      const answer = await bounds(world, c.range, c.tz, c.now);
      expect({
        from: iso(answer.from),
        to: iso(answer.to),
        previous:
          answer.previous === null
            ? null
            : { from: iso(answer.previous.from), to: iso(answer.previous.to) },
      }).toEqual({ from: c.from, to: c.to, previous: c.previous });
    });
  }

  /*
   * Bug caught, one per case: a span closed at both ends (a row at the week's start counted in both
   * weeks) or open at its start; today's start taken as UTC midnight in a zone ahead of UTC.
   */
  const counted: Array<{
    name: string;
    range: UsageRangeName;
    tz: string;
    spends: Array<[string, number]>;
    tokens: number;
  }> = [
    {
      name: 'a row at the start of last week is in it and one at its end is not',
      range: 'last',
      tz: 'UTC',
      spends: [
        ['2026-11-02T00:00:00.000Z', 1],
        ['2026-11-08T23:59:59.999Z', 10],
        ['2026-11-09T00:00:00.000Z', 100],
      ],
      tokens: 11,
    },
    {
      // Kolkata is UTC+5:30, so its midnight was 18:30 UTC the day before
      name: 'today in a zone ahead of UTC counts from its own midnight',
      range: 'today',
      tz: 'Asia/Kolkata',
      spends: [
        ['2026-11-10T18:29:59.999Z', 1],
        ['2026-11-10T18:30:00.000Z', 10],
        ['2026-11-11T15:59:00.000Z', 100],
      ],
      tokens: 110,
    },
  ];

  for (const c of counted) {
    test(c.name, async () => {
      const { spanTotals } = await import('../modules/usageStats/summary');
      const world = await newWorld();
      await weekly(world, before(NOW, HOUR), RESETS);
      const sessionId = await newSession(world, null);
      for (const [when, tokens] of c.spends) await spend(world, sessionId, at(when), tokens);
      const totals = await spanTotals(world.userId, await bounds(world, c.range, c.tz));
      expect(totals.tokens).toBe(c.tokens);
    });
  }
});

// Bug caught: thinking tokens added a second time (they are inside output), or a counted kind left
// out of the sum.
test('tokens add input, output, cache reads and cache writes, and never thinking again', async () => {
  const world = await newWorld();
  const agentId = await h.newAgent(world.userId, { name: 'executor' });
  const sessionId = await newSession(world, agentId);
  await spend(world, sessionId, before(NOW, HOUR), {
    input: 1,
    output: 20,
    cacheRead: 300,
    cacheWrite: 4000,
    thinking: 7,
  });
  const answer = await rows(world, 'all');
  expect(answer.rows.map(({ name, tokens }) => ({ name, tokens }))).toEqual([
    { name: 'executor', tokens: 4321 },
  ]);
  expect(answer.total.tokens).toBe(4321);
});

describe('reviewer figures', () => {
  /*
   * Bug caught, one per case: a running verification counted as finished (or its findings
   * counted); figures shown for an agent that never verified, or per-run figures divided by zero
   * for a reviewer with no finished verification in the range; rounds counted only inside the range,
   * or averaged over verifications instead of tasks.
   */
  test('finished verifications count and a running one does not', async () => {
    const world = await newWorld();
    const reviewer = await h.newAgent(world.userId, { name: 'code-reviewer' });
    const task = await newTask(world, 'Account menu');
    const verdicts: Array<['pass' | 'fail' | null, Array<string>]> = [
      ['pass', []],
      ['fail', ['Missing await', 'Unused import']],
      [null, ['Not yet reported']],
    ];
    for (const [i, [verdict, findings]] of verdicts.entries()) {
      const sessionId = await run(world, reviewer, before(NOW, HOUR), 10);
      await verify(world, task, sessionId, { agent: reviewer, round: i + 1, verdict, findings });
    }
    const [row] = (await rows(world)).rows;
    expect(row?.runs).toBe(3);
    expect(row?.reviewer).toEqual({
      findings: 2,
      finished: 2,
      perRun: 1,
      foundAny: 0.5,
      rounds: 3,
    });
  });

  test('an agent that never verified has none, and a reviewer idle in the range has no rates', async () => {
    const world = await newWorld();
    const worker = await h.newAgent(world.userId, { name: 'executor' });
    const reviewer = await h.newAgent(world.userId, { name: 'security' });
    await run(world, worker, before(NOW, HOUR), 10);
    await run(world, reviewer, before(NOW, HOUR), 10);
    const task = await newTask(world, 'Sign in');
    const earlier = await run(world, reviewer, before(WEEK_START, DAY), 10);
    await verify(world, task, earlier, {
      agent: reviewer,
      round: 1,
      verdict: 'fail',
      findings: ['Unchecked project id'],
    });
    await weekly(world, before(NOW, HOUR), RESETS);
    const answer = await rows(world);
    expect(Object.fromEntries(answer.rows.map((row) => [row.name, row.reviewer]))).toEqual({
      executor: null,
      security: { findings: 0, finished: 0, perRun: null, foundAny: null, rounds: null },
    });
  });

  test('rounds average, over the tasks verified in the range, every verification of each', async () => {
    const world = await newWorld();
    await weekly(world, before(NOW, HOUR), RESETS);
    const reviewer = await h.newAgent(world.userId, { name: 'code-reviewer' });
    const [a, b] = [await newTask(world, 'A'), await newTask(world, 'B')];
    const rounds: Array<[number, number, Date]> = [
      [a, 1, before(WEEK_START, DAY)],
      [a, 2, before(NOW, 2 * HOUR)],
      [a, 3, before(NOW, HOUR)],
      [b, 1, before(NOW, HOUR)],
    ];
    for (const [task, round, when] of rounds) {
      await verify(world, task, await run(world, reviewer, when, 10), {
        agent: reviewer,
        round,
        verdict: 'pass',
      });
    }
    const [row] = (await rows(world)).rows;
    expect(row?.reviewer?.rounds).toBe(2);
    expect(row?.reviewer?.finished).toBe(3);
  });
});

describe('the summary', () => {
  const summary = async (world: World, range: UsageRangeName) => {
    const { usageSummary } = await import('../modules/usageStats/summary');
    return usageSummary(world.userId, await bounds(world, range), NOW);
  };

  /*
   * Bug caught, one per case: the tiles compared with the whole previous week instead of the same
   * stretch of it (or not at all), findings counted from unfinished verifications; a comparison
   * invented for all time; agent time summed from the wrong duration or divided by the wrong
   * unit (usageWorld gives each row a durationApiMs unlike its durationMs).
   */
  test('tiles compare with the same stretch of the previous range', async () => {
    const world = await newWorld();
    await weekly(world, before(NOW, HOUR), RESETS);
    const reviewer = await h.newAgent(world.userId, { name: 'ux' });
    const task = await newTask(world, 'Empty state');
    const now = await run(world, reviewer, before(NOW, HOUR), { input: 500, ms: 4000 });
    await verify(world, task, now, {
      agent: reviewer,
      round: 1,
      verdict: 'fail',
      findings: ['No next step', 'Vague label'],
    });
    await run(world, null, at('2026-11-03T00:00:00.000Z'), { input: 200, ms: 2500 });
    await run(world, null, at('2026-11-05T00:00:00.000Z'), { input: 999, ms: 9000 });
    const { tiles } = await summary(world, 'week');
    expect(tiles).toEqual({
      tokens: { value: 500, previous: 200 },
      secs: { value: 4, previous: 2.5 },
      runs: { value: 1, previous: 1 },
      findings: { value: 2, previous: 0 },
      reviews: { value: 1, previous: 0 },
    });
  });

  test('all time has no previous range to compare with', async () => {
    const world = await newWorld();
    await run(world, null, before(NOW, HOUR), 5);
    const { tiles } = await summary(world, 'all');
    expect(tiles.tokens).toEqual({ value: 5, previous: null });
    expect(tiles.runs).toEqual({ value: 1, previous: null });
  });

  // Bug caught: a step's tokens counted in the wrong 3 hours or the wrong week, the curve not
  // cumulative, or no point at now when now falls between steps.
  test('the weekly chart is cumulative every 3 hours, with a last point at now', async () => {
    const world = await newWorld();
    await weekly(world, before(NOW, HOUR), RESETS);
    const sessionId = await newSession(world, null);
    await spend(world, sessionId, at('2026-11-02T04:00:00.000Z'), 10);
    await spend(world, sessionId, at('2026-11-09T01:00:00.000Z'), 100);
    await spend(world, sessionId, at('2026-11-10T00:00:00.000Z'), 50);
    const { weekly: chart } = await summary(world, 'week');
    const point = (points: typeof chart.current, hour: number): number | undefined =>
      points.find((p) => p.hour === hour)?.tokens;
    expect(chart.start).toBe(WEEK_START.toISOString());
    expect(chart.previous).toHaveLength(57);
    expect([3, 6, 168].map((hour) => point(chart.previous, hour))).toEqual([0, 10, 10]);
    expect([0, 3, 24, 27, 63, 64].map((hour) => point(chart.current, hour))).toEqual([
      0, 100, 100, 150, 150, 150,
    ]);
    expect(chart.current.at(-1)?.hour).toBe(64);
  });
});

describe('the pace of a window', () => {
  /*
   * Bug caught, one per case: the projection taken over the time to now instead of to the read
   * (or over the whole window); a pace shown for a window that has already reset, or for one with
   * no reset to place it.
   */
  const cases: Array<{ name: string; resetsAt: string | null; pace: number | null }> = [
    // read 2 days into the week at 20%: 20 * 7 / 2
    {
      name: 'mid-window, straight on from the read',
      resetsAt: '2026-11-14T16:00:00.000Z',
      pace: 70,
    },
    { name: 'none once the window has reset', resetsAt: '2026-11-11T15:00:00.000Z', pace: null },
    { name: 'none with no reset', resetsAt: null, pace: null },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const { windowWithPace } = await import('../modules/usageStats/summary');
      const answer = windowWithPace(
        { percent: 20, resetsAt: c.resetsAt },
        '2026-11-09T16:00:00.000Z',
        7 * DAY,
        NOW,
      );
      expect(answer?.pace ?? null).toBe(c.pace);
    });
  }
});

describe("an agent's detail", () => {
  const detail = async (world: World, agentId: number, range: UsageRangeName = 'week') => {
    const { agentUsageDetail } = await import('../modules/usageStats/agents');
    return agentUsageDetail(world.userId, agentId, await bounds(world, range));
  };

  // Bug caught: cache reads and cache writes swapped in the breakdown (both are large and look
  // alike), thinking added to output, or the per-run figures divided by sessions' rows instead of
  // runs or by the wrong unit; runs not newest first with their own seconds.
  test('the breakdown keeps each kind apart and the per-run figures divide by runs', async () => {
    const world = await newWorld();
    await weekly(world, before(NOW, HOUR), RESETS);
    const agentId = await h.newAgent(world.userId, { name: 'executor' });
    await run(world, agentId, before(NOW, 2 * HOUR), {
      input: 1,
      output: 20,
      cacheRead: 300,
      cacheWrite: 4000,
      thinking: 7,
      ms: 6000,
    });
    await run(world, agentId, before(NOW, HOUR), {
      input: 10,
      output: 200,
      cacheRead: 3000,
      cacheWrite: 40_000,
      thinking: 70,
      ms: 2000,
    });
    const answer = await detail(world, agentId);
    expect(answer.breakdown).toEqual({
      input: 11,
      output: 220,
      cacheRead: 3300,
      cacheWrite: 44_000,
      thinking: 77,
    });
    expect(answer.row).toMatchObject({
      runs: 2,
      tokens: 47_531,
      secs: 8,
      tokensPerRun: 23_765.5,
      secsPerRun: 4,
    });
    expect(answer.runs.map(({ tokens, secs }) => ({ tokens, secs }))).toEqual([
      { tokens: 43_210, secs: 2 },
      { tokens: 4321, secs: 6 },
    ]);
  });

  // Bug caught: the list of runs unbounded, or its cap dropping the newest instead of the oldest,
  // or moreRuns not counting what the cap hid.
  test('runs stop at the newest 100 and moreRuns counts the rest', async () => {
    const world = await newWorld();
    await weekly(world, before(NOW, HOUR), RESETS);
    const agentId = await h.newAgent(world.userId, { name: 'executor' });
    await sql(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), $1, $2, $3, $4::timestamptz - n * interval '1 minute', now()
         FROM generate_series(1, 105) AS n`,
      [world.accountId, world.userId, agentId, NOW],
    );
    await sql(
      `INSERT INTO "usage" ("accountId", "sessionId", "model", "resultUuid", "inputTokens",
         "outputTokens", "cacheReadTokens", "cacheCreationTokens", "costMicros", "thinkingTokens",
         "webSearchRequests", "durationMs", "durationApiMs", "numTurns", "isError", "createdAt")
       SELECT $1, s."id", 'sonnet', gen_random_uuid(), 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, false,
              s."createdAt"
         FROM "sessions" s WHERE s."agentId" = $2`,
      [world.accountId, agentId],
    );
    const answer = await detail(world, agentId);
    expect(answer.row?.runs).toBe(105);
    expect(answer.runs).toHaveLength(100);
    expect(answer.moreRuns).toBe(5);
    expect(answer.runs[0]?.at).toBe(before(NOW, 60_000).toISOString());
    expect(answer.runs[99]?.at).toBe(before(NOW, 100 * 60_000).toISOString());
  });
});

describe('the sparkline', () => {
  /*
   * Bug caught, one per case: a run at the very start of the range in the bucket before it, a run
   * in the last instant before now put past the last bucket, a run before the range counted, or a
   * run's day taken from the wrong end of its bucket.
   */
  const cases: Array<{
    name: string;
    range: UsageRangeName;
    spends: Array<string>;
    spark: Array<number>;
  }> = [
    {
      name: 'a day-bucketed week counts a run in the bucket of its first row',
      range: 'week',
      spends: [
        '2026-11-08T23:59:59.999Z',
        '2026-11-09T00:00:00.000Z',
        '2026-11-09T23:59:59.999Z',
        '2026-11-10T00:00:00.000Z',
        '2026-11-11T15:59:59.999Z',
      ],
      spark: [2, 1, 1],
    },
    {
      name: 'an hour-bucketed today runs from midnight to the last hour before now',
      range: 'today',
      spends: ['2026-11-10T23:59:59.999Z', '2026-11-11T00:00:00.000Z', '2026-11-11T15:59:59.999Z'],
      spark: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const world = await newWorld();
      await weekly(world, before(NOW, HOUR), RESETS);
      const agentId = await h.newAgent(world.userId, { name: 'executor' });
      for (const when of c.spends) await run(world, agentId, at(when), 1);
      const [row] = (await rows(world, c.range)).rows;
      expect(row?.spark).toEqual(c.spark);
    });
  }
});

describe('the endpoints', () => {
  // a minute ago: inside `week` (the last 7 days with no report) whenever the test runs
  const recent = (): Date => new Date(Date.now() - 60_000);
  const path = (route: string, query: Record<string, string>): string =>
    `/api/v1/usage/${route}?${new URLSearchParams(query).toString()}`;

  // Medium tier. Bug caught: the summary not served, or a bad zone reaching the database as a 500.
  test('the summary answers the caller, and a bad time zone is a 400', async () => {
    const world = await newWorld();
    await run(world, null, recent(), 42);
    const ok = await h.api(
      world.userId,
      'GET',
      path('summary', { range: 'week', tz: 'Europe/London' }),
    );
    expect(ok.status).toBe(200);
    expect(ok.json.range.name).toBe('week');
    expect(ok.json.tiles.tokens.value).toBe(42);
    expect(ok.json.perPercent).toMatchObject({ state: 'learning', reports: 0 });
    const bad = await h.api(
      world.userId,
      'GET',
      path('summary', { range: 'week', tz: 'Mars/Base' }),
    );
    expect(bad.status).toBe(400);
    expect(bad.json.issues[0].path).toBe('tz');
  });

  // Medium tier. Bug caught: the agents rows not served; a lens outside the four answering (or with
  // a 500); a range outside the four accepted.
  test('the rows answer the agents lens, and another lens or range is a 400', async () => {
    const world = await newWorld();
    const agentId = await h.newAgent(world.userId, { name: 'planner' });
    await run(world, agentId, recent(), 7);
    await run(world, null, recent(), 3);
    const ok = await h.api(
      world.userId,
      'GET',
      path('rows', { lens: 'agents', range: 'week', tz: 'UTC' }),
    );
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({
      lens: 'agents',
      total: { runs: 2, tokens: 10 },
      noAgent: { runs: 1, tokens: 3 },
      rows: [{ key: String(agentId), name: 'planner', tokens: 7, share: 0.7, model: 'haiku' }],
    });
    for (const query of [
      { lens: 'people', range: 'week', tz: 'UTC' },
      { lens: 'agents', range: 'month', tz: 'UTC' },
    ]) {
      expect((await h.api(world.userId, 'GET', path('rows', query))).status).toBe(400);
    }
  });

  // Medium tier. Bug caught: runs not newest first, a run not tied to its chat's root or its card,
  // findings not grouped by their text.
  test("an agent's detail lists its runs newest first and its findings grouped", async () => {
    const world = await newWorld();
    const conductor = await h.newAgent(world.userId, { name: 'conductor' });
    const reviewer = await h.newAgent(world.userId, { name: 'test-quality' });
    const root = await newSession(world, conductor, { title: 'Run plan: Inbox' });
    const task = await newTask(world, 'Inbox list');
    const sessions: Array<string> = [];
    for (const [round, findings] of [
      [1, ['Snapshot test added', 'Real timer']],
      [2, ['Real timer']],
    ] as const) {
      const sessionId = await newSession(world, reviewer, { parent: root });
      await spend(world, sessionId, new Date(Date.now() - (3 - round) * 60_000), 10);
      await verify(world, task, sessionId, {
        agent: reviewer,
        round,
        verdict: 'fail',
        findings: [...findings],
      });
      sessions.push(sessionId);
    }
    const ok = await h.api(
      world.userId,
      'GET',
      path(`agents/${reviewer}`, { range: 'week', tz: 'UTC' }),
    );
    expect(ok.status).toBe(200);
    expect(ok.json.agent).toMatchObject({ id: reviewer, name: 'test-quality' });
    expect(ok.json.row).toMatchObject({ runs: 2, reviewer: { findings: 3, finished: 2 } });
    expect(ok.json.runs).toMatchObject([
      {
        sessionId: sessions[1],
        chat: { sessionId: root, title: 'Run plan: Inbox' },
        task: { id: task, title: 'Inbox list' },
        verification: { round: 2, verdict: 'fail', findings: 1 },
        live: false,
      },
      { sessionId: sessions[0], verification: { round: 1 } },
    ]);
    expect(ok.json.moreRuns).toBe(0);
    expect(ok.json.findings).toEqual([
      { text: 'Real timer', count: 2 },
      { text: 'Snapshot test added', count: 1 },
    ]);
  });

  // Authorization, one negative per resource. Bug caught: another user's agent readable by id, or
  // their usage summed into the caller's tiles, rows or totals.
  test("another user's agent is not found and their usage appears in none of the caller's answers", async () => {
    const [mine, theirs] = await Promise.all([newWorld(), newWorld()]);
    const myAgent = await h.newAgent(mine.userId, { name: 'recon' });
    const theirAgent = await h.newAgent(theirs.userId, { name: 'recon' });
    await run(mine, myAgent, recent(), 5);
    await run(theirs, theirAgent, recent(), 5000);
    const query = { range: 'all', tz: 'UTC' };
    const detail = await h.api(mine.userId, 'GET', path(`agents/${theirAgent}`, query));
    expect(detail.status).toBe(404);
    const summary = await h.api(mine.userId, 'GET', path('summary', query));
    expect(summary.json.tiles.tokens.value).toBe(5);
    const listed = await h.api(mine.userId, 'GET', path('rows', { ...query, lens: 'agents' }));
    expect(listed.json.total.tokens).toBe(5);
    expect(listed.json.rows.map((row: { key: string }) => row.key)).toEqual([String(myAgent)]);
  });
});
