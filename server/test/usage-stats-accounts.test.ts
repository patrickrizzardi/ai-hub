import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import {
  move,
  newPlan,
  newSession,
  newTask,
  planned,
  run,
  spend,
  sql,
  verify,
  weekly,
  newWorld as worldOf,
} from './usageWorld';
import type { World } from './usageWorld';

/*
 * The Usage page one Claude account at a time (shared/validation/UsageStats.ts, "The account"):
 * every figure counts the rows of the account the read names, the default one when it names none,
 * each account has its own weekly window, plan-limit figures and tokens-per-1% estimate, and every
 * lens still adds up to that account's Tokens tile. Through the modules at a fixed time, then the
 * endpoints through the real HTTP layer at the real time.
 *
 * High tier: each account has its own plan limit, so a row of one account counted on the other
 * reads as a true share of the wrong limit, and another user's account must never be readable.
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

// A Wednesday. The default account's week resets Monday 00:00, the second's Wednesday 18:00.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const at = (iso: string): Date => new Date(iso);
const before = (date: Date, ms: number): Date => new Date(date.getTime() - ms);

interface Two {
  first: World;
  second: World;
}

// A user with their default account (first) and a second one; both Worlds share the user.
const twoAccounts = async (): Promise<Two> => {
  const first = await worldOf(h);
  return { first, second: { userId: first.userId, accountId: await h.newAccount(first.userId) } };
};

const bounds = async (world: World, range: UsageRangeName, now = NOW) => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(world.accountId, range, 'UTC', now);
};

const lensesOf = async (world: World, range: UsageRangeName = 'all') => {
  const [{ chatUsageRows }, { taskUsageRows }, { planUsageRows }, { agentUsageRows }] =
    await Promise.all([
      import('../modules/usageStats/chats'),
      import('../modules/usageStats/tasks'),
      import('../modules/usageStats/plans'),
      import('../modules/usageStats/agents'),
    ]);
  const b = await bounds(world, range);
  return {
    agents: await agentUsageRows(world.userId, b),
    chats: await chatUsageRows(world.userId, b),
    tasks: await taskUsageRows(world.userId, b),
    plans: await planUsageRows(world.userId, b),
  };
};

const summaryOf = async (world: World, range: UsageRangeName = 'all') => {
  const { usageSummary } = await import('../modules/usageStats/summary');
  return usageSummary(world.userId, await bounds(world, range), NOW);
};

const tokensByKey = (rows: Array<{ key: string; tokens: number }>): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row.key, row.tokens]));

/*
 * One card worked on the first account and verified on the second, a chat of each account, an agent
 * that ran on both, a plan whose planning chat ran on the second, and a session of no agent on the
 * first. Bug caught: a row of one account counted on the other (in a tile, a lens row, an outside
 * total or a detail), a card that ran on two accounts shown whole on each or on only one, or a lens
 * whose column no longer adds up to its own account's Tokens tile.
 */
test('each account counts its own rows, and every lens adds up to its own Tokens tile', async () => {
  const { first, second } = await twoAccounts();
  const coder = await h.newAgent(first.userId, { name: 'coder' });
  const ux = await h.newAgent(first.userId, { name: 'ux' });
  const plan = await newPlan(h, first, 'Board');
  const card = await newTask(first, 'Card', { planId: plan, status: 'inReview' });
  const chatA = await newSession(first, null, { title: 'On the default' });
  const worker = await newSession(first, coder, { parent: chatA });
  await move(first, card, 'inProgress', { by: worker, from: 'queued', at: before(NOW, 5 * HOUR) });
  await spend(first, worker, before(NOW, 4 * HOUR), 1);
  await spend(first, chatA, before(NOW, 3 * HOUR), 20);
  const verifier = await run(second, ux, before(NOW, 2 * HOUR), 300);
  await verify(first, card, verifier, {
    agent: ux,
    round: 1,
    verdict: 'fail',
    findings: ['Missing await'],
  });
  const chatB = await newSession(second, coder, { title: 'On the second' });
  await spend(second, chatB, before(NOW, HOUR), 4000);
  await planned(second, plan, chatB, 'rapid');
  const loose = await run(first, null, before(NOW, HOUR), 50_000);

  const expected = {
    first: {
      tile: 50_021,
      agents: { [coder]: 1 },
      noAgent: 50_020,
      chats: { [chatA]: 21, [loose]: 50_000 },
      chatsOutside: 0,
      tasks: { [card]: 1 },
      plans: { [plan]: 1 },
    },
    second: {
      tile: 4300,
      agents: { [coder]: 4000, [ux]: 300 },
      noAgent: 0,
      chats: { [chatB]: 4000 },
      chatsOutside: 300,
      tasks: { [card]: 300 },
      plans: { [plan]: 4300 },
    },
  };
  for (const [name, world] of [
    ['first', first],
    ['second', second],
  ] as const) {
    const want = expected[name];
    const summary = await summaryOf(world);
    const lenses = await lensesOf(world);
    expect({ name, tile: summary.tiles.tokens.value }).toEqual({ name, tile: want.tile });
    expect({
      name,
      agents: tokensByKey(lenses.agents.rows),
      noAgent: lenses.agents.noAgent.tokens,
    }).toEqual({ name, agents: want.agents, noAgent: want.noAgent });
    expect({
      name,
      chats: tokensByKey(lenses.chats.rows),
      outside: lenses.chats.outside.tokens,
      tasks: tokensByKey(lenses.tasks.rows),
      plans: tokensByKey(lenses.plans.rows),
    }).toEqual({
      name,
      chats: want.chats,
      outside: want.chatsOutside,
      tasks: want.tasks,
      plans: want.plans,
    });
    for (const lens of [lenses.chats, lenses.tasks, lenses.plans]) {
      const column = lens.rows.reduce((sum, row) => sum + row.tokens, lens.outside.tokens);
      expect({ name, lens: lens.lens, column }).toEqual({
        name,
        lens: lens.lens,
        column: want.tile,
      });
    }
    const agentColumn = lenses.agents.rows.reduce(
      (sum, row) => sum + row.tokens,
      lenses.agents.noAgent.tokens,
    );
    expect({ name, agentColumn }).toEqual({ name, agentColumn: want.tile });
  }
  // the two accounts' tiles are the user's whole usage
  const [whole] = await sql(
    `SELECT sum("inputTokens") AS "tokens" FROM "usage"
      WHERE "accountId" IN (SELECT "id" FROM "accounts" WHERE "userId" = $1)`,
    [first.userId],
  );
  expect(Number(whole?.['tokens'])).toBe(expected.first.tile + expected.second.tile);

  // the card's detail shows its worker's part on the first and its verifier's on the second
  const { taskUsageDetail } = await import('../modules/usageStats/tasks');
  const onFirst = await taskUsageDetail(first.userId, card, await bounds(first, 'all'));
  const onSecond = await taskUsageDetail(second.userId, card, await bounds(second, 'all'));
  expect([onFirst.workers[0]?.tokens, onFirst.rounds[0]?.runs[0]?.tokens]).toEqual([1, 0]);
  expect([onSecond.workers[0]?.tokens, onSecond.rounds[0]?.runs[0]?.tokens]).toEqual([0, 300]);
  // the reviewer's findings and the review tile count only the account it reviewed on
  expect((await summaryOf(first)).tiles.findings.value).toBe(0);
  expect((await summaryOf(second)).tiles.findings.value).toBe(1);
  const { agentUsageDetail } = await import('../modules/usageStats/agents');
  const uxOnFirst = await agentUsageDetail(first.userId, ux, await bounds(first, 'all'));
  expect([uxOnFirst.row, uxOnFirst.runs, uxOnFirst.findings]).toEqual([null, [], []]);
});

describe("each account's week", () => {
  const resets = {
    first: at('2026-11-16T00:00:00.000Z'),
    second: at('2026-11-11T18:00:00.000Z'),
  };

  /*
   * In each case the other account reported last. Bug caught, one per case: the week anchored to
   * whichever account reported last (the other account's reset) instead of the account's own; an
   * account with no report of its own borrowing the other's reset instead of the last 7 days.
   */
  const cases: Array<{ name: string; account: 'first' | 'second'; from: string }> = [
    {
      name: 'the default account resets Monday 00:00',
      account: 'first',
      from: '2026-11-09T00:00:00.000Z',
    },
    {
      name: 'the second resets Wednesday 18:00',
      account: 'second',
      from: '2026-11-04T18:00:00.000Z',
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const two = await twoAccounts();
      const other = c.account === 'first' ? 'second' : 'first';
      await weekly(two[c.account], before(NOW, 3 * HOUR), resets[c.account]);
      await weekly(two[other], before(NOW, HOUR), resets[other]);
      const b = await bounds(two[c.account], 'week');
      expect({ from: b.from?.toISOString(), weekStart: b.weekStart.toISOString() }).toEqual({
        from: c.from,
        weekStart: c.from,
      });
      // last week is the 7 days before the account's own week
      const last = await bounds(two[c.account], 'last');
      expect(last.to.toISOString()).toBe(c.from);
    });
  }

  test('an account with no report of its own has the last 7 days', async () => {
    const two = await twoAccounts();
    await weekly(two.first, before(NOW, HOUR), resets.first);
    const b = await bounds(two.second, 'week');
    expect(b.from?.toISOString()).toBe(before(NOW, 7 * DAY).toISOString());
  });
});

// Bug caught: the current week, the list of reports or the 5-hour and weekly figures taken from the
// default account (or from whichever reported last) on the second account's page.
test('each account has its own current week, reports and plan-limit figures', async () => {
  const { first, second } = await twoAccounts();
  const resets = at('2026-11-16T00:00:00.000Z');
  for (let i = 0; i < 5; i++) {
    await sql(
      `INSERT INTO "planLimitReports" ("accountId", "window", "percent", "resetsAt", "measuredAt")
       VALUES ($1, 'sevenDay', $2, $3, $4)`,
      [first.accountId, 10 + i, resets, before(NOW, (i + 1) * HOUR)],
    );
  }
  await spend(first, await newSession(first, null), at('2026-11-10T00:00:00.000Z'), 1_000_000);
  await weekly(second, before(NOW, 2 * HOUR), at('2026-11-11T18:00:00.000Z'));
  const limits = (percent: number) =>
    JSON.stringify({
      fiveHour: { percent, resetsAt: null },
      sevenDay: { percent: percent + 1, resetsAt: null },
      measuredAt: before(NOW, percent * 60_000).toISOString(),
    });
  // the second account reported last, so a "newest across accounts" read would show its 7
  await sql(`UPDATE "accounts" SET "planLimits" = $2::jsonb WHERE "id" = $1`, [
    first.accountId,
    limits(30),
  ]);
  await sql(`UPDATE "accounts" SET "planLimits" = $2::jsonb WHERE "id" = $1`, [
    second.accountId,
    limits(7),
  ]);
  const a = await summaryOf(first, 'week');
  const b = await summaryOf(second, 'week');
  expect([a.week?.report?.percent, a.week?.report?.tokens]).toEqual([10, 1_000_000]);
  expect([a.reports.length, a.fiveHour?.percent, a.sevenDay?.percent]).toEqual([5, 30, 31]);
  // the second account's one report has no usage in its week: it has an account, and no week yet
  expect([b.week, b.reports.length]).toEqual([{ report: null }, 1]);
  expect([b.fiveHour?.percent, b.sevenDay?.percent]).toEqual([7, 8]);
});

describe('the endpoints', () => {
  const recent = (): Date => new Date(Date.now() - 60_000);
  const path = (route: string, query: Record<string, string> = {}): string =>
    `/api/v1/usage/${route}?${new URLSearchParams({ range: 'all', tz: 'UTC', ...query }).toString()}`;

  // Medium tier. Bug caught: the default account not chosen when the read names none (both counted,
  // or the oldest), or a named account not honoured.
  test('a read naming no account counts the default, and a named one counts that one', async () => {
    const { first, second } = await twoAccounts();
    await run(first, null, recent(), 5);
    await run(second, null, recent(), 70);
    // the second account is made the default
    await sql(`UPDATE "accounts" SET "isDefault" = false WHERE "id" = $1`, [first.accountId]);
    await sql(`UPDATE "accounts" SET "isDefault" = true WHERE "id" = $1`, [second.accountId]);
    const tokens = async (query: Record<string, string>) =>
      (await h.api(first.userId, 'GET', path('summary', query))).json.tiles.tokens.value;
    expect(await tokens({})).toBe(70);
    expect(await tokens({ accountId: String(first.accountId) })).toBe(5);
    const rows = await h.api(
      first.userId,
      'GET',
      path('rows', { lens: 'chats', accountId: String(first.accountId) }),
    );
    expect(rows.json.total.tokens).toBe(5);
  });

  // Medium tier. Bug caught: the switch's list missing an account or the default flag, another
  // user's account listed, or an account's reset placed in a week already past.
  test('the accounts list names each account, its default and when its week resets', async () => {
    const { first, second } = await twoAccounts();
    const stranger = await worldOf(h);
    const next = new Date(Date.now() + 2 * DAY);
    await weekly(second, recent(), next);
    // a reset three weeks back rolls forward to the one that holds now
    await weekly(first, recent(), new Date(next.getTime() - 21 * DAY + HOUR));
    const ok = await h.api(first.userId, 'GET', '/api/v1/usage/accounts');
    expect(ok.status).toBe(200);
    expect(
      ok.json.accounts.map((a: { id: number; isDefault: boolean; weekResetsAt: string }) => [
        a.id,
        a.isDefault,
        a.weekResetsAt,
      ]),
    ).toEqual([
      [first.accountId, true, new Date(next.getTime() + HOUR).toISOString()],
      [second.accountId, false, next.toISOString()],
    ]);
    const theirs = await h.api(stranger.userId, 'GET', '/api/v1/usage/accounts');
    expect(theirs.json.accounts.map((a: { id: number }) => a.id)).toEqual([stranger.accountId]);
  });

  /*
   * Authorization and input, one per case. Bug caught: another user's account readable by id
   * through any read (or told apart from a missing one), a malformed id reaching the database as a
   * 500 or read as the default, and an account of another user counting rows when a module is
   * handed it directly.
   */
  test("another user's account and a missing one are not found, and a malformed one is a 400", async () => {
    const { first } = await twoAccounts();
    const stranger = await worldOf(h);
    const agent = await h.newAgent(first.userId, { name: 'recon' });
    await run(stranger, null, recent(), 9000);
    const [maxId] = await sql(`SELECT max("id") AS "id" FROM "accounts"`, []);
    const missing = String(Number(maxId?.['id']) + 1000);
    const routes = ['summary', 'rows?lens=agents', `agents/${agent}`];
    for (const route of routes) {
      const [name, lens] = route.split('?lens=');
      const query = (accountId: string) => ({
        accountId,
        ...(lens === undefined ? {} : { lens }),
      });
      const foreign = await h.api(
        first.userId,
        'GET',
        path(name ?? '', query(String(stranger.accountId))),
      );
      const absent = await h.api(first.userId, 'GET', path(name ?? '', query(missing)));
      expect({ route, foreign: foreign.status, absent: absent.status }).toEqual({
        route,
        foreign: 404,
        absent: 404,
      });
      expect(foreign.json).toEqual(absent.json);
      for (const bad of ['abc', '0', '-1', '1.5', '99999999999999999999']) {
        const refused = await h.api(first.userId, 'GET', path(name ?? '', query(bad)));
        expect({
          route,
          bad,
          status: refused.status,
          field: refused.json.issues?.[0]?.path,
        }).toEqual({
          route,
          bad,
          status: 400,
          field: 'accountId',
        });
      }
    }
    const { spanTotals } = await import('../modules/usageStats/summary');
    const theirs = await bounds(stranger, 'all', new Date());
    expect((await spanTotals(first.userId, theirs)).tokens).toBe(0);
  });
});
