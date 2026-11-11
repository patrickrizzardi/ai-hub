import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';
import type { PlanLimitReport, TokensPerPercent } from '../../shared/validation/PlanLimits';

/*
 * The plan-limit history (modules/claude/planLimitHistory.ts) against a scratch database: the
 * recorder through notePlanLimits, the way a run's stream reaches it, read back through
 * listReports; and the tokens-per-1% estimator over reports and usage rows written as the hub
 * writes them. High tier: the estimator is a calculation every share on the Usage page is divided
 * by, and the recorder decides which reports become its samples.
 *
 * The estimator has ten cases where High tier gets about eight per unit: each is one boundary of
 * its definition (the sample count on each side of five, each of the two exclusions, each of the
 * two ways tokens are scoped, and the two degenerate ratios), and none repeats another's contract.
 */

let db: ScratchDatabase;

beforeAll(async () => {
  db = await startScratchDatabase();
});

afterAll(async () => {
  await db.stop();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// The weekly window the estimator cases sit in, and the time they are asked at.
const RESETS = new Date('2026-11-12T00:00:00.000Z');
const START = new Date(RESETS.getTime() - 7 * DAY);
const NOW = new Date(RESETS.getTime() - DAY);

const after = (from: Date, hours: number): Date => new Date(from.getTime() + hours * HOUR);

// An account with one session, as the hub keeps them.
const newAccount = async (): Promise<{ id: number; sessionId: string }> => {
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const { default: Session } = await import('../database/models/Session');
  const user = await User.create({
    email: `${crypto.randomUUID()}@test.local`,
    password: 'unused',
    name: 'U',
  });
  const account = await Account.create({ userId: user.id, name: 'Claude', weeklyReset: START });
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId: account.id, userId: user.id });
  return { id: account.id, sessionId };
};

// One usage row of `tokens` tokens, split over the four counted kinds, with thinking tokens set
// inside output as the CLI reports them (the estimator must not add them a second time).
const spend = async (
  account: { id: number; sessionId: string },
  at: Date,
  tokens: number,
): Promise<void> => {
  const tenth = tokens / 10;
  const [input, cacheRead, cacheWrite] = [tenth, tenth * 6, tenth];
  const output = tokens - input - cacheRead - cacheWrite;
  await db.sequelize.query(
    `INSERT INTO "usage" ("accountId", "sessionId", "model", "resultUuid", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "costMicros", "thinkingTokens",
       "webSearchRequests", "durationMs", "durationApiMs", "numTurns", "isError", "createdAt")
     VALUES ($1, $2, 'sonnet', $3, $4, $5, $6, $7, 1, $8, 0, 1, 1, 1, false, $9)`,
    {
      bind: [
        account.id,
        account.sessionId,
        crypto.randomUUID(),
        input,
        output,
        cacheRead,
        cacheWrite,
        output / 2,
        at,
      ],
    },
  );
};

const weekly = async (
  accountId: number,
  at: Date,
  percent: number,
  resetsAt: Date | null = RESETS,
): Promise<void> => {
  await db.sequelize.query(
    `INSERT INTO "planLimitReports" ("accountId", "window", "percent", "resetsAt", "measuredAt")
     VALUES ($1, 'sevenDay', $2, $3, $4)`,
    { bind: [accountId, percent, resetsAt, at] },
  );
};

// Spends `tokens` at each of the hours given, and reads a weekly report one minute after each.
const week = async (
  account: { id: number; sessionId: string },
  steps: Array<{ hour: number; tokens: number; percent: number }>,
  windowStart = START,
  resetsAt = RESETS,
): Promise<void> => {
  for (const { hour, tokens, percent } of steps) {
    if (tokens > 0) await spend(account, after(windowStart, hour), tokens);
    await weekly(account.id, after(windowStart, hour + 1 / 60), percent, resetsAt);
  }
};

// Five samples at 1000 tokens per percent each.
const even = [5, 10, 20, 30, 40].map((percent, i) => ({
  hour: i + 1,
  tokens: (percent - ([0, 5, 10, 20, 30][i] ?? 0)) * 1000,
  percent,
}));

const learning = (reports: number): TokensPerPercent => ({
  state: 'learning',
  tokensPer1: null,
  spread: null,
  reports,
  needed: 5,
});

const calibrated = (tokensPer1: number, spread: number): TokensPerPercent => ({
  state: 'calibrated',
  tokensPer1,
  spread,
  reports: 5,
  needed: 5,
});

const estimate = async (accountId: number): Promise<TokensPerPercent> => {
  const { tokensPerPercent } = await import('../modules/claude/planLimitHistory');
  return tokensPerPercent(accountId, NOW);
};

const close = (answer: TokensPerPercent): TokensPerPercent => ({
  ...answer,
  tokensPer1: answer.tokensPer1 === null ? null : Number(answer.tokensPer1.toFixed(6)),
  spread: answer.spread === null ? null : Number(answer.spread.toFixed(6)),
});

describe('tokensPerPercent', () => {
  /*
   * Bug caught, one per case: an estimate from nothing; an estimate (or a spread) shown before five
   * samples; no estimate at five, or the mean of ratios given where the pooled ratio is defined, or
   * a population spread; a sub-5% report counted, whose rounding would swamp it; a report with no
   * reset counted against a window it cannot place; identical samples given a spread; a report from
   * an earlier week counted from the current week's start (or the current week's reports counted
   * from the earlier one's); another account's usage counted; a week with no usage calibrating to zero
   * (every share on the page divided by nothing); a report read after `now` counted.
   */
  const cases: Array<{
    name: string;
    build: (account: { id: number; sessionId: string }) => Promise<void>;
    answer: TokensPerPercent;
  }> = [
    { name: 'no reports', build: async () => Promise.resolve(), answer: learning(0) },
    {
      name: 'four samples are still learning',
      build: async (a) => week(a, even.slice(0, 4)),
      answer: learning(4),
    },
    {
      // tokens 1000, 3000, 4000, 5000, 8000 at 5, 10, 20, 25, 40%: ratios 200, 300, 200, 200, 200
      name: 'five samples calibrate to the pooled ratio',
      build: async (a) =>
        week(a, [
          { hour: 1, tokens: 1000, percent: 5 },
          { hour: 2, tokens: 2000, percent: 10 },
          { hour: 3, tokens: 1000, percent: 20 },
          { hour: 4, tokens: 1000, percent: 25 },
          { hour: 5, tokens: 3000, percent: 40 },
        ]),
      answer: calibrated(210, Number(Math.sqrt(2000).toFixed(6))),
    },
    {
      name: 'a report under 5% is no sample',
      build: async (a) => {
        await weekly(a.id, after(START, 0.5), 4);
        await week(a, even.slice(0, 4));
      },
      answer: learning(4),
    },
    {
      name: 'a report with no reset is no sample',
      build: async (a) => {
        await week(a, even.slice(0, 4));
        await weekly(a.id, after(START, 10), 50, null);
      },
      answer: learning(4),
    },
    {
      name: 'identical samples have no spread',
      build: async (a) => week(a, even),
      answer: calibrated(1000, 0),
    },
    {
      // the earlier week: 5000 tokens at 5% (1000 per percent); this week 200 per percent four
      // times, so (5000 + 1000 + 2000 + 3000 + 4000) / (5 + 5 + 10 + 15 + 20)
      name: "a report from an earlier week counts from that week's own start",
      build: async (a) => {
        const earlier = new Date(START.getTime() - 7 * DAY);
        await week(a, [{ hour: 1, tokens: 5000, percent: 5 }], earlier, START);
        await week(a, [
          { hour: 1, tokens: 1000, percent: 5 },
          { hour: 2, tokens: 1000, percent: 10 },
          { hour: 3, tokens: 1000, percent: 15 },
          { hour: 4, tokens: 1000, percent: 20 },
        ]);
      },
      answer: {
        ...calibrated(Number((15_000 / 55).toFixed(6)), 0),
        spread: Number(Math.sqrt((4 * 160 ** 2 + 640 ** 2) / 4).toFixed(6)),
      },
    },
    {
      name: "another account's usage is not counted",
      build: async (a) => {
        const other = await newAccount();
        await spend(other, after(START, 0.5), 1_000_000);
        await week(a, even);
      },
      answer: calibrated(1000, 0),
    },
    {
      name: 'a week with no usage is no calibration',
      build: async (a) =>
        week(
          a,
          even.map((step) => ({ ...step, tokens: 0 })),
        ),
      answer: learning(5),
    },
    {
      name: 'a report read after now is not counted',
      build: async (a) => {
        await week(a, even.slice(0, 4));
        await weekly(a.id, after(NOW, 1), 50);
      },
      answer: learning(4),
    },
  ];

  for (const { name, build, answer } of cases) {
    test(name, async () => {
      const account = await newAccount();
      await build(account);
      expect(close(await estimate(account.id))).toEqual(answer);
    });
  }
});

const report = (
  sevenDay: { utilization: number; resetsAt: number } | null,
  fiveHour: { utilization: number; resetsAt: number } | null = null,
): Record<string, unknown> => ({
  status: 'allowed',
  unifiedWindows: {
    ...(fiveHour === null ? {} : { five_hour: fiveHour }),
    ...(sevenDay === null ? {} : { seven_day: sevenDay }),
  },
});

const WEEK_RESET = 1_793_869_200; // 2026-11-05T09:00:00Z
const FIVE_RESET = 1_793_534_400; // 2026-11-01T12:00:00Z

describe('the recorder', () => {
  /*
   * Bug caught, one per case: a window missing from the first report's history; a row per API
   * request instead of per change (an unchanged report written again); a percent change, or a new
   * week whose percent happens to match, not recorded; a row invented for a window the report did
   * not name; a report with two windows writing a row per window each time it is sent again; reports landing out of the order they were noted.
   */
  const cases: Array<{
    name: string;
    reports: Array<Record<string, unknown>>;
    stored: Array<Pick<PlanLimitReport, 'window' | 'percent' | 'resetsAt'>>;
  }> = [
    {
      name: 'the first report writes a row per reported window',
      reports: [
        report(
          { utilization: 0.3, resetsAt: WEEK_RESET },
          { utilization: 0.1, resetsAt: FIVE_RESET },
        ),
      ],
      // newest first: one report's windows share a read time, and the weekly one is written second
      stored: [
        { window: 'sevenDay', percent: 30, resetsAt: '2026-11-05T09:00:00.000Z' },
        { window: 'fiveHour', percent: 10, resetsAt: '2026-11-01T12:00:00.000Z' },
      ],
    },
    {
      name: 'the same figures twice write one row',
      reports: [
        report({ utilization: 0.3, resetsAt: WEEK_RESET }),
        report({ utilization: 0.3, resetsAt: WEEK_RESET }),
      ],
      stored: [{ window: 'sevenDay', percent: 30, resetsAt: '2026-11-05T09:00:00.000Z' }],
    },
    {
      name: 'a percent change writes one more',
      reports: [
        report({ utilization: 0.3, resetsAt: WEEK_RESET }),
        report({ utilization: 0.31, resetsAt: WEEK_RESET }),
      ],
      stored: [
        { window: 'sevenDay', percent: 31, resetsAt: '2026-11-05T09:00:00.000Z' },
        { window: 'sevenDay', percent: 30, resetsAt: '2026-11-05T09:00:00.000Z' },
      ],
    },
    {
      name: 'a reset change with the same percent writes one more',
      reports: [
        report({ utilization: 0.3, resetsAt: WEEK_RESET }),
        report({ utilization: 0.3, resetsAt: WEEK_RESET + 7 * 86_400 }),
      ],
      stored: [
        { window: 'sevenDay', percent: 30, resetsAt: '2026-11-12T09:00:00.000Z' },
        { window: 'sevenDay', percent: 30, resetsAt: '2026-11-05T09:00:00.000Z' },
      ],
    },
    {
      name: 'a two-window report sent twice writes one row per window',
      reports: [
        report(
          { utilization: 0.3, resetsAt: WEEK_RESET },
          { utilization: 0.1, resetsAt: FIVE_RESET },
        ),
        report(
          { utilization: 0.3, resetsAt: WEEK_RESET },
          { utilization: 0.1, resetsAt: FIVE_RESET },
        ),
      ],
      stored: [
        { window: 'sevenDay', percent: 30, resetsAt: '2026-11-05T09:00:00.000Z' },
        { window: 'fiveHour', percent: 10, resetsAt: '2026-11-01T12:00:00.000Z' },
      ],
    },
    {
      name: 'a window absent from the report writes nothing for it',
      reports: [report(null, { utilization: 0.1, resetsAt: FIVE_RESET })],
      stored: [{ window: 'fiveHour', percent: 10, resetsAt: '2026-11-01T12:00:00.000Z' }],
    },
    {
      name: 'reports noted in order land in order',
      reports: [0.1, 0.2, 0.3, 0.4].map((u) => report({ utilization: u, resetsAt: WEEK_RESET })),
      stored: [40, 30, 20, 10].map((percent) => ({
        window: 'sevenDay' as const,
        percent,
        resetsAt: '2026-11-05T09:00:00.000Z',
      })),
    },
  ];

  for (const { name, reports, stored } of cases) {
    test(name, async () => {
      const { notePlanLimits, planLimitsSettled } = await import('../modules/claude/planLimits');
      const { listReports } = await import('../modules/claude/planLimitHistory');
      const { id } = await newAccount();
      for (const info of reports) notePlanLimits(id, info);
      await planLimitsSettled();
      const rows = await listReports(id, 10);
      expect(rows.map(({ window, percent, resetsAt }) => ({ window, percent, resetsAt }))).toEqual(
        stored,
      );
    });
  }
});

// Bug caught: a listed report's tokens counted from a different start than the estimator's sample
// (so the list and the estimate disagree), a report with no reset given tokens it cannot place, or
// a report marked as a sample that the estimator leaves out (under 5%, no reset, read after now), or
// a 0% report divided by.
test('the listed weekly reports carry the tokens and sample flag the estimator reads', async () => {
  const { listWeeklyReports } = await import('../modules/claude/planLimitHistory');
  const account = await newAccount();
  await weekly(account.id, after(START, 0.5), 2);
  await week(account, [
    { hour: 1, tokens: 1000, percent: 5 },
    { hour: 2, tokens: 3000, percent: 10 },
  ]);
  await weekly(account.id, after(START, 3), 12, null);
  await weekly(account.id, after(NOW, 1), 50);
  await weekly(account.id, after(START, 0.2), 0);
  const listed = await listWeeklyReports(account.id, 10, NOW);
  expect(
    listed.map(({ percent, tokens, tokensPer1, sample }) => ({
      percent,
      tokens,
      tokensPer1,
      sample,
    })),
  ).toEqual([
    { percent: 12, tokens: null, tokensPer1: null, sample: false },
    { percent: 10, tokens: 4000, tokensPer1: 400, sample: true },
    { percent: 5, tokens: 1000, tokensPer1: 200, sample: true },
    { percent: 2, tokens: 0, tokensPer1: 0, sample: false },
    { percent: 0, tokens: 0, tokensPer1: null, sample: false },
  ]);
});
