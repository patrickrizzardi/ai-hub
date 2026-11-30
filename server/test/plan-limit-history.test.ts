import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';
import type { PlanLimitReport } from '../../shared/validation/PlanLimits';
import type { WeekReport } from '../../shared/validation/UsageStats';

/*
 * The plan-limit history (modules/claude/planLimitHistory.ts) against a scratch database: the
 * recorder through notePlanLimits, the way a run's stream reaches it, read back through
 * listReports; and the current week (newest weekly report and its tokens) over reports and usage
 * rows written as the hub writes them. High tier: the week's tokens are what every share on the
 * Usage page is divided by, and the recorder decides which reports exist for it.
 *
 * The current week has ten cases where High tier gets about eight per unit: each is one boundary
 * of its definition (which report, which tokens, and each way there is no week), and none repeats
 * another's contract.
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

const currentWeek = async (accountId: number): Promise<WeekReport | null> => {
  const { currentWeekReport } = await import('../modules/claude/planLimitHistory');
  return currentWeekReport(accountId, NOW);
};

describe('currentWeekReport', () => {
  /*
   * Bug caught, one per case: a week invented from nothing; an older report used while a newer one
   * exists (pooling, or the first one read); a new report not replacing the old one's percent and
   * tokens; a report's tokens counted from another start or end than its own week; thinking tokens
   * added twice; another account's usage counted; a report read after `now` used; a report with no
   * reset placed in a week; a report of a week that has reset used for the new week; a week with
   * no usage handed back, which every share would be divided by.
   */
  const cases: Array<{
    name: string;
    build: (account: { id: number; sessionId: string }) => Promise<void>;
    answer: Pick<WeekReport, 'percent' | 'tokens'> | null;
  }> = [
    { name: 'no report yet', build: async () => Promise.resolve(), answer: null },
    {
      // the 30% report counts the 6000 tokens before it, not the 4000 spent after
      name: 'one report: its percent over the tokens up to it',
      build: async (a) => {
        await spend(a, after(START, 1), 2000);
        await spend(a, after(START, 5), 4000);
        await weekly(a.id, after(START, 6), 30);
        await spend(a, after(START, 20), 4000);
      },
      answer: { percent: 30, tokens: 6000 },
    },
    {
      name: 'a new report replaces the old one, counting the tokens up to itself',
      build: async (a) => {
        await week(a, [
          { hour: 1, tokens: 1000, percent: 10 },
          { hour: 2, tokens: 3000, percent: 25 },
        ]);
        await weekly(a.id, after(START, 30), 40);
      },
      answer: { percent: 40, tokens: 4000 },
    },
    {
      name: 'a report of the same percent read later still counts to its own read time',
      build: async (a) => {
        await week(a, [{ hour: 1, tokens: 1000, percent: 10 }]);
        await spend(a, after(START, 10), 1000);
        await weekly(a.id, after(START, 11), 10);
      },
      answer: { percent: 10, tokens: 2000 },
    },
    {
      name: "usage before the report's window start is not counted",
      build: async (a) => {
        await spend(a, new Date(START.getTime() - HOUR), 9000);
        await week(a, [{ hour: 1, tokens: 1000, percent: 50 }]);
      },
      answer: { percent: 50, tokens: 1000 },
    },
    {
      name: "another account's usage is not counted",
      build: async (a) => {
        const other = await newAccount();
        await spend(other, after(START, 0.5), 1_000_000);
        await week(a, [{ hour: 1, tokens: 1000, percent: 5 }]);
      },
      answer: { percent: 5, tokens: 1000 },
    },
    {
      name: 'a report read after now is not used',
      build: async (a) => {
        await week(a, [{ hour: 1, tokens: 1000, percent: 5 }]);
        await weekly(a.id, after(NOW, 1), 50);
      },
      answer: { percent: 5, tokens: 1000 },
    },
    {
      name: 'a newest report with no reset places no week',
      build: async (a) => {
        await week(a, [{ hour: 1, tokens: 1000, percent: 5 }]);
        await weekly(a.id, after(START, 10), 50, null);
      },
      answer: null,
    },
    {
      name: 'a report of a week that has reset is no current week',
      build: async (a) => {
        await week(a, [{ hour: 1, tokens: 1000, percent: 5 }]);
        const { currentWeekReport } = await import('../modules/claude/planLimitHistory');
        expect(await currentWeekReport(a.id, new Date(RESETS.getTime() + HOUR))).toBeNull();
      },
      answer: { percent: 5, tokens: 1000 },
    },
    {
      name: 'a week with no usage has no week to divide by',
      build: async (a) => week(a, [{ hour: 1, tokens: 0, percent: 20 }]),
      answer: null,
    },
  ];

  for (const { name, build, answer } of cases) {
    test(name, async () => {
      const account = await newAccount();
      await build(account);
      const week = await currentWeek(account.id);
      expect(week === null ? null : { percent: week.percent, tokens: week.tokens }).toEqual(answer);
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

// Bug caught: a listed report's tokens counted from a different start than the current week's (so
// the list and the shares disagree), a report with no reset given tokens it cannot place, a report
// read after now listed, or a 0% report divided by.
test('the listed weekly reports carry the tokens the current week counts', async () => {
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
    listed.map(({ percent, tokens, tokensPer1 }) => ({ percent, tokens, tokensPer1 })),
  ).toEqual([
    { percent: 12, tokens: null, tokensPer1: null },
    { percent: 10, tokens: 4000, tokensPer1: 400 },
    { percent: 5, tokens: 1000, tokensPer1: 200 },
    { percent: 2, tokens: 0, tokensPer1: 0 },
    { percent: 0, tokens: 0, tokensPer1: null },
  ]);
});
