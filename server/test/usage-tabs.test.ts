import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import type { EfficiencyView, TrendMetric, TrendSplit } from '../../shared/validation/UsageTabs';
import {
  hubRun,
  newSession,
  newTask,
  STRANGER,
  request,
  seedStranger,
  spend,
  sql,
  verify,
  newWorld as worldOf,
} from './usageWorld';
import type { Request, Spend, World } from './usageWorld';

/*
 * The Usage page's Efficiency, Reliability and Trends tabs and the Spend tab's per-run spread
 * (shared/validation/UsageTabs.ts, UsageStats.ts): each figure at its boundaries, each tab on one
 * account at a time, and each tab adding up to the Spend tab's figures. Through the modules at a
 * fixed time, then the endpoints through the real HTTP layer at the real time.
 *
 * High tier: these are the figures the owner judges his agents by, so a wrong rate, percentile,
 * bucket or account reads as a true verdict on an agent; another user's account must never be
 * readable.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A Wednesday.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const at = (iso: string): Date => new Date(iso);
const before = (date: Date, ms: number): Date => new Date(date.getTime() - ms);
const after = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

const newWorld = async (): Promise<World> => worldOf(h);

const boundsOf = async (world: World, range: UsageRangeName, tz = 'UTC', now = NOW) => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(world.accountId, range, tz, now);
};

const efficiency = async (
  world: World,
  view: EfficiencyView = 'agent',
  range: UsageRangeName = 'all',
) => {
  const { usageEfficiency } = await import('../modules/usageStats/efficiency');
  return usageEfficiency(world.userId, await boundsOf(world, range), view);
};

const reliability = async (world: World, range: UsageRangeName = 'all') => {
  const { usageReliability } = await import('../modules/usageStats/reliability');
  return usageReliability(world.userId, await boundsOf(world, range));
};

const trends = async (
  world: World,
  metric: TrendMetric,
  split: TrendSplit,
  range: UsageRangeName = 'all',
  tz = 'UTC',
  now = NOW,
) => {
  const { usageTrends } = await import('../modules/usageStats/trends');
  return usageTrends(world.userId, await boundsOf(world, range, tz, now), metric, split);
};

const summaryOf = async (world: World, range: UsageRangeName = 'all') => {
  const { usageSummary } = await import('../modules/usageStats/summary');
  return usageSummary(world.userId, await boundsOf(world, range), NOW);
};

/*
 * One run of a session as the hub records it: the runs row starting at `start`, its API requests
 * half a minute in, and its result's usage a minute in. Returns the runId.
 */
const runWith = async (
  world: World,
  sessionId: string,
  start: Date,
  usage: Array<Spend>,
  requests: Array<Request> = [],
): Promise<string> => {
  const runId = await hubRun(world, sessionId, {
    startedAt: start,
    endedAt: after(start, 2 * MINUTE),
    outcome: 'finished',
  });
  for (const r of requests) await request(sessionId, runId, after(start, MINUTE / 2), r);
  for (const u of usage) await spend(world, sessionId, after(start, MINUTE), u);
  return runId;
};

describe('Efficiency', () => {
  /*
   * Bug caught, one per case: a hit rate of 0 shown as no figure (or a division by zero) when the
   * runs read and wrote no cache; a figure shown when nothing ran; reads not counted over input,
   * reads and writes.
   */
  const hits: Array<{ name: string; usage: Array<Spend>; want: number | null }> = [
    { name: 'nothing ran: no rate', usage: [], want: null },
    { name: 'no cache reads and no writes: 0', usage: [{ input: 100 }], want: 0 },
    {
      name: 'reads over input, reads and writes',
      usage: [{ input: 10, cacheRead: 60, cacheWrite: 30 }],
      want: 0.6,
    },
  ];
  for (const c of hits) {
    test(`cache hit: ${c.name}`, async () => {
      const world = await newWorld();
      const agent = await h.newAgent(world.userId, { name: 'coder' });
      if (c.usage.length > 0) {
        await runWith(world, await newSession(world, agent), before(NOW, HOUR), c.usage);
      }
      const answer = await efficiency(world);
      expect(answer.tiles.cacheHit.value).toBe(c.want);
      expect(answer.rows.map((row) => row.cacheHit)).toEqual(c.usage.length === 0 ? [] : [c.want]);
    });
  }

  /*
   * Bug caught: thinking over output divided by zero (or shown as 0) for runs that wrote nothing,
   * or thinking added to output (it is inside it) so the share reads low.
   */
  const thinking: Array<{ name: string; usage: Spend; want: number | null }> = [
    { name: 'no output: no share', usage: { input: 5 }, want: null },
    { name: 'thinking is part of output', usage: { output: 100, thinking: 25 }, want: 0.25 },
  ];
  for (const c of thinking) {
    test(`thinking share: ${c.name}`, async () => {
      const world = await newWorld();
      const agent = await h.newAgent(world.userId, { name: 'coder' });
      await runWith(world, await newSession(world, agent), before(NOW, HOUR), [c.usage]);
      expect((await efficiency(world)).rows[0]?.thinkingShare).toBe(c.want);
    });
  }

  /*
   * One run with an expected miss that wrote nothing again, one with an expected miss, a first
   * request (nothing to compare with, so its cache write is the miss) and an unexpected one. Bug
   * caught: an expected miss counted as unexpected or the other way, a miss that wrote nothing
   * counted, a first request's miss lost because its missTokens is null, the share taken over the
   * wrong whole, or the miss shown without where it happened.
   */
  test('expected and unexpected misses', async () => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'coder' });
    const session = await newSession(world, agent, { title: 'Inbox' });
    await runWith(
      world,
      session,
      before(NOW, HOUR),
      [{ input: 10 }],
      [
        { cacheWrite: 500, missExpected: 'firstRequest' },
        { cacheWrite: 0, missTokens: 0, missExpected: 'cacheExpired' },
        { cacheWrite: 40, missTokens: 40, missExpected: 'compacted', cacheWrite5m: 40 },
        { cacheWrite: 300, missTokens: 300, missAlarm: true, cacheWrite1h: 300 },
      ],
    );
    const answer = await efficiency(world);
    const byReason = Object.fromEntries(
      answer.misses.map((m) => [m.reason, [m.requests, m.tokens, m.perMiss, m.share]]),
    );
    expect(byReason).toEqual({
      firstRequest: [1, 500, 500, 500 / 840],
      modelChanged: [0, 0, null, 0],
      cacheExpired: [0, 0, null, 0],
      cliChanged: [0, 0, null, 0],
      compacted: [1, 40, 40, 40 / 840],
      unexplained: [1, 300, 300, 300 / 840],
    });
    expect(answer.misses.find((m) => m.reason === 'unexplained')?.mostFrom).toEqual({
      id: agent,
      name: 'coder',
    });
    expect([answer.tiles.misses.value, answer.tiles.missTokens]).toEqual([1, 300]);
    expect(answer.rows[0]).toMatchObject({
      misses: 1,
      missTokens: 300,
      cacheWrite5m: 40,
      cacheWrite1h: 300,
      expected: { firstRequest: 1, modelChanged: 0, cacheExpired: 0, cliChanged: 0, compacted: 1 },
    });
    expect(answer.alarms).toEqual([
      {
        at: after(before(NOW, HOUR), MINUTE / 2).toISOString(),
        agentId: agent,
        model: 'sonnet',
        tokens: 300,
        place: {
          sessionId: session,
          task: null,
          round: null,
          chat: { sessionId: session, title: 'Inbox' },
        },
      },
    ]);
  });

  /*
   * Runs with 1, 2, 3 and 4 requests (an even count) for one agent and a single run for another.
   * Bug caught: an interpolated median (2.5 for the even count) instead of the nearest rank, a 95th
   * percentile short of the largest of four, or a spread of one run that is not that run.
   */
  test('percentiles of one run and of an even count, by nearest rank', async () => {
    const world = await newWorld();
    const many = await h.newAgent(world.userId, { name: 'many' });
    const one = await h.newAgent(world.userId, { name: 'one' });
    for (const n of [3, 1, 4, 2]) {
      const requests = Array.from({ length: n }, () => ({ input: 10 }));
      await runWith(
        world,
        await newSession(world, many),
        before(NOW, HOUR),
        [{ input: 1, turns: n }],
        requests,
      );
    }
    await runWith(
      world,
      await newSession(world, one),
      before(NOW, HOUR),
      [{ input: 1, turns: 7, ttftMs: 900 }],
      [{ input: 30 }],
    );
    const rows = Object.fromEntries((await efficiency(world)).rows.map((row) => [row.name, row]));
    expect(rows['many']?.requests).toEqual({
      total: 10,
      perRun: { avg: 2.5, median: 2, p95: 4 },
    });
    expect(rows['many']?.turns.perRun).toEqual({ avg: 2.5, median: 2, p95: 4 });
    // every request of these runs is 10 tokens, whatever their number
    expect(rows['many']?.tokensPerRequest).toEqual({ avg: 10, median: 10, p95: 10 });
    expect(rows['one']?.requests.perRun).toEqual({ avg: 1, median: 1, p95: 1 });
    expect(rows['one']?.firstTokenMs).toEqual({ avg: 900, median: 900, p95: 900 });
    // a result that reported no first token counts in no spread
    expect(rows['many']?.firstTokenMs).toBeNull();
  });

  /*
   * A run whose result used opus and haiku: one result, two usage rows that both carry its time.
   * Bug caught: the result's wall time counted once per model row (here doubling it) on any tab,
   * the Spend tab included; a model with tokens but no run of its own dropped from the per-model
   * view or given a run.
   */
  test('a result on two models counts its time once, and a model with no runs keeps its tokens', async () => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'coder' });
    const resultUuid = crypto.randomUUID();
    await runWith(world, await newSession(world, agent), before(NOW, HOUR), [
      { input: 1000, ms: 4000, apiMs: 3000, model: 'opus', resultUuid },
      { input: 10, ms: 4000, apiMs: 3000, model: 'haiku', resultUuid },
    ]);
    const byAgent = await efficiency(world, 'agent');
    expect([byAgent.rows[0]?.secs, byAgent.rows[0]?.apiSecs, byAgent.rows[0]?.offApiSecs]).toEqual([
      4, 3, 1,
    ]);
    expect(byAgent.tiles.apiShare.value).toBe(0.75);
    expect((await summaryOf(world)).tiles.secs.value).toBe(4);
    const byModel = await efficiency(world, 'model');
    expect(byModel.rows.map((row) => [row.key, row.runs, row.tokens, row.secs])).toEqual([
      ['opus', 1, 1000, 4],
      ['haiku', 0, 10, 0],
    ]);
    expect(byModel.modelMix.map((m) => [m.model, m.tokens])).toEqual([
      ['opus', 1000],
      ['haiku', 10],
    ]);
    expect(byModel.noAgent).toBeNull();
  });

  /*
   * One session ran on the default account, then on the second, with a request in each run; a
   * session of no agent ran on the default. Bug caught: a request counted on the account its session
   * ran on last instead of its run's, an account counting the other's usage, or the agent rows and
   * noAgent not adding up to the account's Tokens tile.
   */
  test('each account counts its own runs, and the rows add up to its Tokens tile', async () => {
    const first = await newWorld();
    const second: World = { userId: first.userId, accountId: await h.newAccount(first.userId) };
    const agent = await h.newAgent(first.userId, { name: 'coder' });
    const session = await newSession(second, agent);
    await runWith(first, session, before(NOW, 3 * HOUR), [{ input: 100 }], [{ input: 100 }]);
    await runWith(
      second,
      session,
      before(NOW, 2 * HOUR),
      [{ input: 7 }],
      [{ input: 7, missTokens: 200, missAlarm: true }],
    );
    await runWith(first, await newSession(first, null), before(NOW, HOUR), [{ input: 30 }]);
    const onFirst = await efficiency(first);
    const onSecond = await efficiency(second);
    expect([onFirst.rows[0]?.requests.total, onFirst.tiles.misses.value]).toEqual([1, 0]);
    expect([onSecond.rows[0]?.requests.total, onSecond.tiles.misses.value]).toEqual([1, 1]);
    for (const [world, answer] of [
      [first, onFirst],
      [second, onSecond],
    ] as const) {
      const column = answer.rows.reduce(
        (sum, row) => sum + row.tokens,
        answer.noAgent?.tokens ?? 0,
      );
      expect(column).toBe((await summaryOf(world)).tiles.tokens.value);
    }
    expect([onFirst.noAgent?.tokens, onSecond.noAgent?.tokens]).toEqual([30, 0]);
  });
});

describe('Reliability', () => {
  /*
   * One run of each outcome and one still open, for one agent, and a run of no agent. Bug caught:
   * an open run counted as ended or in the run times, stalled left out of the error rate or
   * interrupted out of the stop rate, outcomes that do not add up to ended plus running, a run with
   * no result given a terminal reason, or an error kind with the wrong meaning.
   */
  test('how runs ended, with a run still open', async () => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'coder' });
    const start = before(NOW, 5 * HOUR);
    const runs = [
      { outcome: 'finished', secs: 2, reason: 'completed' },
      { outcome: 'failed', secs: 4, kind: 'overloaded', reason: 'api_error' },
      { outcome: 'stalled', secs: 10, kind: 'stall' },
      { outcome: 'stopped', secs: 1, reason: 'aborted_streaming' },
      { outcome: 'interrupted', secs: 3, reason: 'aborted_tools' },
      { outcome: null, secs: 0 },
    ] as const;
    for (const [i, r] of runs.entries()) {
      const session = await newSession(world, agent);
      const startedAt = after(start, i * 30 * MINUTE);
      await hubRun(world, session, {
        startedAt,
        endedAt: after(startedAt, r.secs * 1000),
        outcome: r.outcome,
        errorKind: 'kind' in r ? r.kind : null,
      });
      if ('reason' in r)
        await spend(world, session, after(startedAt, 500), { input: 1, terminalReason: r.reason });
    }
    await hubRun(world, await newSession(world, null), {
      startedAt: start,
      endedAt: after(start, 1000),
      outcome: 'finished',
    });
    const answer = await reliability(world);
    expect(answer.tiles).toMatchObject({
      ended: { value: 6 },
      running: 1,
      errorRate: { value: 2 / 6 },
      stopRate: { value: 2 / 6 },
      runSecsP95: { value: 10 },
    });
    const row = answer.rows[0];
    expect(row).toMatchObject({
      name: 'coder',
      runs: 6,
      finished: 1,
      failed: 1,
      stalled: 1,
      stopped: 1,
      interrupted: 1,
      running: 1,
      errorRate: 2 / 5,
      stopRate: 2 / 5,
      // the five that ended: 1, 2, 3, 4 and 10 s
      runSecs: { avg: 4, median: 3, p95: 10 },
      errorKind: 'overloaded',
      otherKinds: 1,
    });
    const ended = (f: typeof answer.noAgent): number =>
      f.finished + f.failed + f.stalled + f.stopped + f.interrupted;
    expect(ended(answer.noAgent) + (row === undefined ? 0 : ended(row) + row.running)).toBe(
      answer.tiles.ended.value + answer.tiles.running,
    );
    expect(answer.errorKinds.map((k) => [k.kind, k.meaning, k.runs, k.agents])).toEqual([
      ['overloaded', 'The API answered overloaded (529)', 1, ['coder']],
      ['stall', 'The hub’s stall watchdog stopped it', 1, ['coder']],
    ]);
    const reasons = Object.fromEntries(
      answer.terminalReasons.map((t) => [`${t.reason}/${t.hasResult}`, [t.runs, t.meaning]]),
    );
    expect(reasons['null/false']).toEqual([
      2,
      'No result was reported, so the usage table has no row for the run’s last call',
    ]);
    expect(reasons['completed/true']).toEqual([1, 'The agent finished its turn']);
    expect(answer.unfinished.map((u) => u.outcome)).toEqual([
      'interrupted',
      'stopped',
      'stalled',
      'failed',
    ]);
  });

  /*
   * A session that ran on the default account (usage there), then on the second (usage there), then
   * failed before any result while its last account is the second. Bug caught: a run counted on the
   * account its session ran on last instead of where its usage went, or a run with no usage counted
   * on no account at all.
   */
  test('a run counts on the account its usage went to', async () => {
    const first = await newWorld();
    const second: World = { userId: first.userId, accountId: await h.newAccount(first.userId) };
    const agent = await h.newAgent(first.userId, { name: 'coder' });
    const session = await newSession(second, agent);
    await runWith(first, session, before(NOW, 3 * HOUR), [{ input: 1 }]);
    await runWith(second, session, before(NOW, 2 * HOUR), [{ input: 1 }]);
    await hubRun(second, session, {
      startedAt: before(NOW, HOUR),
      outcome: 'failed',
      errorKind: 'auth',
    });
    expect([
      (await reliability(first)).tiles.ended.value,
      (await reliability(first)).tiles.errorRate.value,
    ]).toEqual([1, 0]);
    const onSecond = await reliability(second);
    expect([onSecond.tiles.ended.value, onSecond.tiles.errorRate.value]).toEqual([2, 0.5]);
  });
});

describe('Trends', () => {
  /*
   * London leaves summer time at 02:00 on Sunday 25 October 2026, so its 25th is 25 hours long.
   * Seven days to Wednesday the 28th at noon UTC. Bug caught: buckets cut at UTC midnight (the row
   * at 23:30 UTC on the 24th is the 25th in London), days stepped 24 hours from the first (the row
   * at 23:30 UTC on the 25th falls in the 26th), or a week earlier taken as 168 hours rather than the
   * same local day (the row at 23:30 UTC on 20 October is 00:30 on the 21st in London).
   */
  test('a day is midnight to midnight in the zone, across a clock change', async () => {
    const world = await newWorld();
    const session = await newSession(world, null);
    await spend(world, session, at('2026-10-01T12:00:00.000Z'), 1);
    await spend(world, session, at('2026-10-20T23:30:00.000Z'), 5);
    await spend(world, session, at('2026-10-24T23:30:00.000Z'), 2);
    await spend(world, session, at('2026-10-25T23:30:00.000Z'), 3);
    const now = at('2026-10-28T12:00:00.000Z');
    const answer = await trends(world, 'tokens', 'agent', 'week', 'Europe/London', now);
    expect(answer.buckets.map((b) => [b.from, b.to])).toEqual([
      ['2026-10-21T12:00:00.000Z', '2026-10-21T23:00:00.000Z'],
      ['2026-10-21T23:00:00.000Z', '2026-10-22T23:00:00.000Z'],
      ['2026-10-22T23:00:00.000Z', '2026-10-23T23:00:00.000Z'],
      ['2026-10-23T23:00:00.000Z', '2026-10-24T23:00:00.000Z'],
      ['2026-10-24T23:00:00.000Z', '2026-10-26T00:00:00.000Z'],
      ['2026-10-26T00:00:00.000Z', '2026-10-27T00:00:00.000Z'],
      ['2026-10-27T00:00:00.000Z', '2026-10-28T00:00:00.000Z'],
      ['2026-10-28T00:00:00.000Z', '2026-10-28T12:00:00.000Z'],
    ]);
    expect(answer.buckets.map((b) => b.value)).toEqual([0, 0, 0, 0, 5, 0, 0, 0]);
    expect(answer.buckets.map((b) => b.weekEarlier)).toEqual([0, 0, 0, 0, 0, 0, 0, 5]);
    expect(answer.tiles.busiest).toEqual({
      from: '2026-10-24T23:00:00.000Z',
      to: '2026-10-26T00:00:00.000Z',
      value: 5,
    });
  });

  /*
   * Two agents and a session of no agent, on two models, this week and last, with a reviewer's
   * findings; and the same user's second account, which must count in none of it. Bug caught, one
   * per metric: buckets, rows and noAgent that do not add up to the range's total, a total that
   * differs from the Spend tab's tile (now and in the range before), or the other account's rows
   * counted.
   */
  const metrics: Array<{ metric: TrendMetric; tile: 'tokens' | 'secs' | 'runs' | 'findings' }> = [
    { metric: 'tokens', tile: 'tokens' },
    { metric: 'time', tile: 'secs' },
    { metric: 'runs', tile: 'runs' },
    { metric: 'findings', tile: 'findings' },
  ];
  let world: World;
  beforeAll(async () => {
    world = await newWorld();
    const second: World = { userId: world.userId, accountId: await h.newAccount(world.userId) };
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const ux = await h.newAgent(world.userId, { name: 'ux' });
    const card = await newTask(world, 'Card');
    const seeded: Array<[World, number | null, number, Spend]> = [
      [world, coder, 2 * DAY, { input: 100, ms: 3000, model: 'opus' }],
      [world, coder, 3 * HOUR, { input: 40, ms: 1000 }],
      [world, ux, 26 * HOUR, { input: 7, ms: 9000, model: 'haiku' }],
      [world, null, HOUR, { input: 3, ms: 500 }],
      [world, coder, 8 * DAY, { input: 11, ms: 2000 }],
      [world, ux, 9 * DAY, { input: 13, ms: 4000 }],
      [second, coder, 2 * HOUR, { input: 999, ms: 99_000 }],
    ];
    for (const [owner, agent, ago, figures] of seeded) {
      const session = await newSession(owner, agent);
      await spend(owner, session, before(NOW, ago), figures);
      if (agent === ux) {
        await verify(world, card, session, {
          agent: ux,
          round: 1,
          verdict: 'fail',
          findings: ['a', 'b'],
        });
      }
    }
  });
  for (const { metric, tile } of metrics) {
    test(`${metric} adds up to the Spend tab`, async () => {
      const summary = await summaryOf(world, 'week');
      for (const split of ['agent', 'model'] as const) {
        const answer = await trends(world, metric, split, 'week');
        const buckets = answer.buckets.reduce((sum, b) => sum + b.value, 0);
        const rows = answer.rows.reduce((sum, row) => sum + row.value, answer.noAgent?.value ?? 0);
        const previous = answer.rows.reduce(
          (sum, row) => sum + (row.previous ?? 0),
          answer.noAgent?.previous ?? 0,
        );
        expect({ split, buckets, rows, total: answer.tiles.total.value }).toEqual({
          split,
          buckets: summary.tiles[tile].value,
          rows: summary.tiles[tile].value,
          total: summary.tiles[tile].value,
        });
        const before = summary.tiles[tile].previous;
        expect({ split, previous: answer.tiles.total.previous, rows: previous }).toEqual({
          split,
          previous: before,
          rows: before ?? 0,
        });
      }
    });
  }
});

/*
 * Another user's runs, requests, usage, sessions, agents and verifications, in the same hours as the
 * caller's own run. Bug caught: a query of Efficiency, Reliability or Trends joining a table without
 * the caller's user, so another user's figures, agent names or error text join the caller's (a
 * stranger with no data, as the endpoint tests seed, proves only the 404).
 */
test("another user's data reaches none of Efficiency, Reliability and Trends", async () => {
  const world = await newWorld();
  const agent = await h.newAgent(world.userId, { name: 'coder' });
  const session = await newSession(world, agent);
  await runWith(world, session, before(NOW, 2 * HOUR), [{ input: 100, ms: 2000 }], [{ input: 90 }]);
  const read = async () => ({
    byAgent: await efficiency(world),
    byModel: await efficiency(world, 'model'),
    reliability: await reliability(world),
    trends: await Promise.all(
      (['tokens', 'time', 'runs', 'findings'] as const).map(async (metric) =>
        trends(world, metric, metric === 'tokens' ? 'model' : 'agent'),
      ),
    ),
  });
  const alone = await read();
  const stranger = await seedStranger(h, before(NOW, 3 * HOUR));
  const withStranger = await read();
  expect(withStranger).toEqual(alone);
  // the stranger's own tabs show what was seeded, so the comparison above has something to miss
  const own = [await efficiency(stranger), await reliability(stranger)] as const;
  expect([own[0].tiles.misses.value, own[1].errorKinds.length]).toEqual([1, 1]);
  expect(JSON.stringify(withStranger)).not.toContain(STRANGER);
});

describe('the endpoints', () => {
  const recent = (): Date => new Date(Date.now() - MINUTE);
  const path = (tab: string, query: Record<string, string>): string =>
    `/api/v1/usage/tabs/${tab}?${new URLSearchParams({ range: 'all', tz: 'UTC', ...query }).toString()}`;
  const tabs = [
    { tab: 'efficiency', query: { view: 'agent' }, bad: { view: 'team' }, field: 'view' },
    { tab: 'reliability', query: {}, bad: { range: 'year' }, field: 'range' },
    {
      tab: 'trends',
      query: { metric: 'tokens', split: 'agent' },
      bad: { metric: 'cost' },
      field: 'metric',
    },
  ] as const;

  /*
   * Medium tier, one per tab. Bug caught: the route not reached or not counting the default account
   * when the read names none, a bad view, range or metric answered with anything but a 400 on its
   * field, or another user's account readable (and told apart from a missing one).
   */
  for (const { tab, query, bad, field } of tabs) {
    test(`${tab}: the default account, a bad value and another user's account`, async () => {
      const mine = await newWorld();
      const stranger = await newWorld();
      const agent = await h.newAgent(mine.userId, { name: 'coder' });
      const session = await newSession(mine, agent);
      await hubRun(mine, session, { startedAt: recent(), outcome: 'finished' });
      await spend(mine, session, recent(), 42);
      const ok = await h.api(mine.userId, 'GET', path(tab, query));
      expect(ok.status).toBe(200);
      const counted =
        tab === 'efficiency'
          ? ok.json.rows[0]?.tokens
          : tab === 'reliability'
            ? ok.json.tiles.ended.value
            : ok.json.tiles.total.value;
      expect(counted).toBe(tab === 'reliability' ? 1 : 42);
      const refused = await h.api(mine.userId, 'GET', path(tab, { ...query, ...bad }));
      expect([refused.status, refused.json.issues?.[0]?.path]).toEqual([400, field]);
      const foreign = await h.api(
        mine.userId,
        'GET',
        path(tab, { ...query, accountId: String(stranger.accountId) }),
      );
      const [maxId] = await sql(`SELECT max("id") AS "id" FROM "accounts"`, []);
      const absent = await h.api(
        mine.userId,
        'GET',
        path(tab, { ...query, accountId: String(Number(maxId?.['id']) + 1000) }),
      );
      expect([foreign.status, absent.status]).toEqual([404, 404]);
      expect(foreign.json).toEqual(absent.json);
    });
  }
});
