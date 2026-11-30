import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { UsagePickerSchema } from '../../shared/validation/UsagePicker';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import { sql } from './usageWorld';

/*
 * The Usage page's Rules and picker tab (shared/validation/UsagePicker.ts): each definition at its
 * boundaries, through the modules at a fixed time, then the endpoint through the real HTTP layer.
 * The cases are the ones the work order for the tab names.
 *
 * High tier: these figures decide whether the owner raises the picker's cap, keeps or drops a
 * rule, or removes an agent's rules, so a timeout read as an answer, a percentile off by one rank,
 * a rule counted for an agent that excluded it or another user's calls in the sums would each read
 * as a true finding and be acted on.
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
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

interface CallFields {
  purpose?: 'relevance' | 'session-title';
  agent?: number | null;
  outcome?: 'ok' | 'timeout' | 'error';
  latency?: number;
  cap?: number;
  offered?: number;
  picked?: Array<number>;
  // input, cache write, cache read, output; none reported when left out
  tokens?: [number, number, number, number];
  usd?: number;
  at?: Date;
}

// One row of modelCalls as the picker writes it (modelCalls/modelCalls.ts recordModelCall), at `at`.
const call = async (userId: number, f: CallFields = {}): Promise<void> => {
  const [input, write, read, output] = f.tokens ?? [null, null, null, null];
  await sql(
    `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "model", "outcome", "timeoutMs",
       "latencyMs", "inputTokens", "cacheWriteTokens", "cacheReadTokens", "outputTokens",
       "estimatedUsd", "ruleCount", "pickedRuleIds", "createdAt")
     VALUES ($14, $1, $2, 'haiku', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::bigint[], $13)`,
    [
      userId,
      f.agent ?? null,
      f.outcome ?? 'ok',
      f.cap ?? 4000,
      f.latency ?? 500,
      input,
      write,
      read,
      output,
      f.usd ?? null,
      f.offered ?? 3,
      f.outcome === undefined || f.outcome === 'ok' ? (f.picked ?? []) : [],
      f.at ?? ago(HOUR),
      f.purpose ?? 'relevance',
    ],
  );
};

const tab = async (userId: number, range: UsageRangeName = 'all', tz = 'UTC', now = NOW) => {
  const { resolvePickerRange } = await import('../modules/usageStats/pickerRange');
  const { usagePicker } = await import('../modules/usageStats/picker');
  return usagePicker(
    userId,
    'relevance',
    await resolvePickerRange({ userId, purpose: 'relevance' }, range, tz, now),
  );
};

const rangeOf = async (range: UsageRangeName, tz: string, now: Date) => {
  const { resolvePickerRange } = await import('../modules/usageStats/pickerRange');
  const { rangeOf: asAnswer } = await import('../modules/usageStats/range');
  return asAnswer(
    await resolvePickerRange({ userId: await h.newUser(), purpose: 'relevance' }, range, tz, now),
  );
};

describe('the picker', () => {
  /*
   * Latency over every call, timeouts included, as a spread. Bug caught: a percentile that
   * interpolates or picks the wrong rank (the 95th of one call must be that call; the median of an
   * even count is the lower middle value, nearest rank), or timeouts left out of the latency.
   */
  const spreads: Array<{
    name: string;
    calls: Array<CallFields>;
    avg: number;
    median: number;
    p95: number;
  }> = [
    { name: 'one call', calls: [{ latency: 300 }], avg: 300, median: 300, p95: 300 },
    {
      name: 'an even count',
      calls: [{ latency: 400 }, { latency: 100 }, { latency: 300 }, { latency: 200 }],
      avg: 250,
      median: 200,
      p95: 400,
    },
    {
      name: 'a timeout, which waits the whole cap',
      calls: [{ latency: 100 }, { latency: 4000, outcome: 'timeout' }],
      avg: 2050,
      median: 100,
      p95: 4000,
    },
  ];
  test.each(spreads)('latency of $name', async ({ calls, avg, median, p95 }) => {
    const userId = await h.newUser();
    const agent = await h.newAgent(userId, { name: 'worker' });
    for (const fields of calls) await call(userId, { ...fields, agent });
    const answer = await tab(userId);
    expect(answer.panel.latencyMs).toEqual({ average: avg, p95 });
    expect(answer.tiles.latencyMs.average.value).toBe(avg);
    expect(answer.tiles.latencyMs.p95.value).toBe(p95);
    expect(answer.agents[0]?.latencyMs).toEqual({ avg, median, p95 });
  });

  /*
   * Answered, timed out and errored are told apart, and add up. Bug caught: an errored call counted
   * as answered or as a timeout, or a deleted agent's calls (agentId nulled) dropped from the agent
   * rows so they stop adding up to the tile.
   */
  test('answered, timed out and errored add up to the calls, and the agents add up to the tile', async () => {
    const userId = await h.newUser();
    const a = await h.newAgent(userId, { name: 'alpha' });
    const b = await h.newAgent(userId, { name: 'beta' });
    await call(userId, { agent: a });
    await call(userId, { agent: a, outcome: 'timeout' });
    await call(userId, { agent: b, outcome: 'error' });
    await call(userId, { agent: b, outcome: 'error' });
    await call(userId, { agent: null });
    const answer = await tab(userId);
    expect(answer.panel).toMatchObject({ calls: 5, answered: 2, timedOut: 1, errored: 2 });
    expect(answer.tiles.calls.value).toBe(5);
    expect(answer.tiles.calls.answeredShare.value).toBe(0.4);
    expect(answer.tiles.timedOut.value).toBe(0.2);
    expect(
      answer.agents.map((r) => [r.name, r.calls, r.answered, r.timedOut, r.errored, r.timeoutRate]),
    ).toEqual([
      ['alpha', 2, 1, 1, 0, 0.5],
      ['beta', 2, 0, 0, 2, 0],
      [null, 1, 1, 0, 0, 0],
    ]);
    expect(answer.agents.reduce((sum, row) => sum + row.calls, 0)).toBe(answer.tiles.calls.value);
  });

  /*
   * Two caps in one range. Bug caught: one blended timeout rate hiding that the 4 s cap times out
   * far less than the 2.5 s one, or a cap change read from a hard-coded date, or marked on the wrong
   * bucket.
   */
  test('two caps in force in one range: a rate for each, and the change marked', async () => {
    const userId = await h.newUser();
    const days = [4, 3, 2, 1];
    await call(userId, { cap: 2500, outcome: 'timeout', at: ago(days[0]! * DAY) });
    await call(userId, { cap: 2500, outcome: 'ok', at: ago(days[1]! * DAY) });
    await call(userId, { cap: 4000, outcome: 'ok', at: ago(days[2]! * DAY) });
    await call(userId, { cap: 4000, outcome: 'ok', at: ago(days[3]! * DAY) });
    const answer = await tab(userId);
    expect(answer.panel.caps).toEqual([
      { timeoutMs: 2500, calls: 2, timedOut: 1, timeoutRate: 0.5 },
      { timeoutMs: 4000, calls: 2, timedOut: 0, timeoutRate: 0 },
    ]);
    expect(answer.tiles.timedOut.caps).toEqual(answer.panel.caps);
    expect(answer.capChanges).toHaveLength(1);
    const [change] = answer.capChanges;
    expect(change).toMatchObject({ at: ago(2 * DAY).toISOString(), fromMs: 2500, toMs: 4000 });
    const bucket = answer.buckets[change?.bucket ?? -1];
    expect(bucket && bucket.from <= change!.at && change!.at < bucket.to).toBe(true);
    // one cap in force reports no per-cap tile
    const single = await tab(userId, 'week');
    expect(single.tiles.timedOut.caps).toEqual([]);
  });

  /*
   * Bug caught: a change at the first call of the range going unmarked because the comparison call
   * is before the range (a lag taken over the range's own rows).
   */
  test('a cap change at the first call of the range is compared with the call before it', async () => {
    const userId = await h.newUser();
    await call(userId, { cap: 2500, at: ago(2 * DAY) });
    await call(userId, { cap: 4000, at: ago(HOUR) });
    const today = await tab(userId, 'today');
    expect(today.capChanges.map((c) => [c.fromMs, c.toMs, c.bucket])).toEqual([
      [2500, 4000, today.buckets.length - 1],
    ]);
    expect(today.panel.caps).toEqual([{ timeoutMs: 4000, calls: 1, timedOut: 0, timeoutRate: 0 }]);
  });

  /*
   * Bug caught: picks per call averaged over every call (so timeouts, which pick none, dilute it),
   * or a call that picked none left out of the share that picked none, or a call offered no rule
   * adding to the offered rules and so lowering the share picked.
   */
  test('picks per call with a call that picked none, and offered rules picked with a call offered none', async () => {
    const userId = await h.newUser();
    await call(userId, { offered: 4, picked: [1, 2] });
    await call(userId, { offered: 4, picked: [] });
    await call(userId, { offered: 0, picked: [] });
    await call(userId, { offered: 4, outcome: 'timeout' });
    const answer = await tab(userId);
    expect(answer.tiles.picksPerCall.value).toBeCloseTo(2 / 3, 10);
    expect(answer.tiles.pickedNone.value).toBeCloseTo(2 / 3, 10);
    expect(answer.panel.offered).toEqual({ picked: 2, offered: 8, rate: 0.25 });
    const none = await (async () => {
      const other = await h.newUser();
      await call(other, { offered: 0 });
      return (await tab(other)).panel.offered;
    })();
    expect(none).toEqual({ picked: 0, offered: 0, rate: null });
  });

  /*
   * Tokens by kind over every call, per answered call, and dollars. Bug caught: a call that
   * reported no usage (a timeout) counted as a null that turns a sum into null, or the per-call
   * average divided by every call.
   */
  test('tokens and estimated dollars', async () => {
    const userId = await h.newUser();
    await call(userId, { tokens: [10, 20, 30, 40], usd: 0.5 });
    await call(userId, { tokens: [30, 0, 10, 20], usd: 0.25 });
    await call(userId, { outcome: 'timeout' });
    const { panel } = await tab(userId);
    expect(panel.tokens).toEqual({
      input: 40,
      cacheWrite: 20,
      cacheRead: 40,
      output: 60,
      total: 160,
    });
    expect(panel.tokensPerAnswered).toEqual({
      input: 20,
      cacheWrite: 10,
      cacheRead: 20,
      output: 30,
      total: 80,
    });
    expect(panel.estimatedUsd).toBe(0.75);
    const agents = (await tab(userId)).agents[0];
    expect(agents?.tokens).toEqual({ avg: 80, median: 60, p95: 100 });
  });

  /*
   * Buckets in a time zone across a clock change. Bug caught: days cut at UTC midnight, or the
   * 25-hour day of the fall back split or shifted so a call lands in the wrong day.
   */
  test('buckets are local days, and the day of a clock change is 25 hours', async () => {
    const userId = await h.newUser();
    // New York fell back on 1 November 2026: local days start 04:00Z on the 31st, 04:00Z on the
    // 1st (25 hours long), then 05:00Z on the 2nd
    await call(userId, { at: new Date('2026-11-01T03:30:00Z') });
    await call(userId, { at: new Date('2026-11-01T05:30:00Z') });
    await call(userId, { at: new Date('2026-11-02T04:30:00Z') });
    await call(userId, { at: new Date('2026-11-02T05:30:00Z') });
    const answer = await tab(userId, 'all', 'America/New_York');
    const [first, second, third] = answer.buckets;
    // `all` starts at the first call, so its first bucket is cut there
    expect([first?.from, first?.answered]).toEqual(['2026-11-01T03:30:00.000Z', 1]);
    expect([second?.from, second?.to, second?.answered]).toEqual([
      '2026-11-01T04:00:00.000Z',
      '2026-11-02T05:00:00.000Z',
      2,
    ]);
    expect([third?.from, third?.answered]).toEqual(['2026-11-02T05:00:00.000Z', 1]);
    expect(answer.buckets.reduce((sum, b) => sum + b.answered, 0)).toBe(4);
    expect(answer.size).toBe('day');
    expect((await tab(userId, 'today', 'America/New_York')).size).toBe('hour');
  });

  /*
   * Bug caught: the calendar week cut at UTC Monday for a caller whose Monday started earlier, or
   * `last` found by subtracting 168 hours, which is an hour off after a clock change.
   */
  test.each([
    {
      name: 'Auckland, ahead of UTC',
      tz: 'Pacific/Auckland',
      now: NOW,
      week: '2026-11-08T11:00:00.000Z',
      last: ['2026-11-01T11:00:00.000Z', '2026-11-08T11:00:00.000Z'],
    },
    {
      name: 'UTC',
      tz: 'UTC',
      now: NOW,
      week: '2026-11-09T00:00:00.000Z',
      last: ['2026-11-02T00:00:00.000Z', '2026-11-09T00:00:00.000Z'],
    },
    {
      name: 'New York, the week after the clocks fell back',
      tz: 'America/New_York',
      now: new Date('2026-11-04T16:00:00Z'),
      week: '2026-11-02T05:00:00.000Z',
      last: ['2026-10-26T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
    },
  ])('the week starts on Monday 00:00 in $name', async ({ tz, now, week, last }) => {
    const thisWeek = await rangeOf('week', tz, now);
    expect([thisWeek.from, thisWeek.to]).toEqual([week, now.toISOString()]);
    expect(thisWeek.previous?.from).toBe(last[0]);
    const lastWeek = await rangeOf('last', tz, now);
    expect([lastWeek.from, lastWeek.to]).toEqual([last[0], last[1]]);
  });

  test('a call at 01:00 Monday in Auckland is this week there and last week in UTC', async () => {
    const userId = await h.newUser();
    await call(userId, { at: new Date('2026-11-08T12:00:00Z') });
    await call(userId, { at: new Date('2026-11-08T10:00:00Z') });
    const auckland = await Promise.all([
      tab(userId, 'week', 'Pacific/Auckland'),
      tab(userId, 'last', 'Pacific/Auckland'),
    ]);
    const utc = await Promise.all([tab(userId, 'week'), tab(userId, 'last')]);
    expect(auckland.map((a) => a.panel.calls)).toEqual([1, 1]);
    expect(utc.map((a) => a.panel.calls)).toEqual([0, 2]);
  });

  /*
   * Bug caught: another user's calls, agents, rules or injections reaching this user's sums.
   */
  test("another user's calls and rules are never counted", async () => {
    const mine = await h.newUser();
    const theirs = await h.newUser();
    const their = await h.newAgent(theirs, { name: 'theirs' });
    const rule = await h.newRule(theirs, {
      name: 'their rule',
      description: 'd',
      content: 'c',
      trigger: { by: 'RELEVANCE' },
    });
    await call(theirs, { agent: their, picked: [rule] });
    await call(mine);
    const answer = await tab(mine);
    expect(answer.panel.calls).toBe(1);
    expect(answer.agents.map((r) => r.id)).toEqual([null]);
    expect(answer.rules).toEqual([]);
  });
});

describe('the endpoint', () => {
  const path = (query: Record<string, string>): string =>
    `/api/v1/usage/tabs/rules?${new URLSearchParams({ range: 'all', tz: 'UTC', ...query }).toString()}`;

  /*
   * Medium tier. Bug caught: the route not reached, an answer that does not match its contract, a
   * purpose left out not defaulting to relevance, or a bad range or purpose answered with
   * anything but a 400 on its field.
   */
  test('the answer, the default purpose and a bad range or purpose', async () => {
    const userId = await h.newUser();
    const agent = await h.newAgent(userId, { name: 'worker' });
    const rule = await h.newRule(userId, {
      name: 'be careful',
      description: 'when it matters',
      content: 'Be careful.',
      trigger: { by: 'RELEVANCE' },
    });
    await call(userId, { agent, picked: [rule], offered: 1 });
    const ok = await h.api(userId, 'GET', path({}));
    expect(ok.status).toBe(200);
    const answer = v.parse(UsagePickerSchema, ok.json);
    expect(answer.purpose).toBe('relevance');
    expect(answer.panel.calls).toBe(1);
    expect(answer.rules.map((r) => [r.name, r.picked])).toEqual([['be careful', 1]]);
    const named = await h.api(userId, 'GET', path({ purpose: 'relevance', accountId: '1' }));
    expect(named.status).toBe(200);
    for (const query of [{ range: 'year' }, { purpose: 'summaries' }, { tz: 'Nowhere/Land' }]) {
      const refused = await h.api(userId, 'GET', path(query));
      expect([refused.status, refused.json.issues?.[0]?.path]).toEqual([
        400,
        Object.keys(query)[0],
      ]);
    }
  });

  /*
   * Medium tier. Bug caught: the session-naming Haiku calls (purpose session-title) missing from
   * the Usage figures or counted with the relevance picker's, so the owner cannot see what naming
   * costs. The same endpoint answers for each purpose with that purpose's calls and tokens only.
   */
  test('session-title calls are counted under their own purpose and not under relevance', async () => {
    const userId = await h.newUser();
    await call(userId, { tokens: [100, 0, 0, 10] });
    await call(userId, { purpose: 'session-title', tokens: [20, 0, 0, 5] });
    await call(userId, { purpose: 'session-title', tokens: [30, 0, 0, 6], outcome: 'timeout' });
    const naming = v.parse(
      UsagePickerSchema,
      (await h.api(userId, 'GET', path({ purpose: 'session-title' }))).json,
    );
    const picker = v.parse(UsagePickerSchema, (await h.api(userId, 'GET', path({}))).json);
    expect([naming.purpose, naming.panel.calls, naming.panel.tokens.total]).toEqual([
      'session-title',
      2,
      61,
    ]);
    expect([picker.purpose, picker.panel.calls, picker.panel.tokens.total]).toEqual([
      'relevance',
      1,
      110,
    ]);
    // the Tokens tile of the naming view is the panel's tokens, each in its own purpose
    expect([naming.tiles.tokens.value, picker.tiles.tokens.value]).toEqual([61, 110]);
  });
});
