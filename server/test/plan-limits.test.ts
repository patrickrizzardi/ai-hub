import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The plan's usage windows (modules/claude/planLimits.ts) through the real HTTP layer, socket and
 * database (harness.ts): a run's report stored on its account, served by GET /api/v1/plan-limits and
 * pushed to the account's owner. What a turn's stream hands to it is in turn-notices.test.ts; how
 * the CLI's report is read is in shared/validation/PlanLimits.test.ts. Run with the compose stack up.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const report = (sevenDay: number): Record<string, unknown> => ({
  status: 'allowed',
  unifiedWindows: {
    five_hour: { utilization: 0, resetsAt: 1_793_534_400 },
    seven_day: { utilization: sevenDay, resetsAt: 1_793_869_200 },
  },
});

// Medium tier (the endpoint and its push), plus the one cross-user check this data needs. Bug
// caught: a report not stored or not served, a push for a report whose figures did not change (one
// per API request), no push when they did, or one user's figures served or pushed to another; a
// report shown under every account instead of the one it was made on, or a push that does not say
// which account it is for.
test('a report is stored and pushed to its owner once per change, and served to no one else', async () => {
  const { notePlanLimits, planLimitsSettled } = await import('../modules/claude/planLimits');
  const [owner, stranger] = await Promise.all([h.newUser(), h.newUser()]);
  const [account] = await Promise.all([h.newAccount(owner), h.newAccount(stranger)]);
  const other = await h.newAccount(owner);
  const before = await h.api(owner, 'GET', '/api/v1/plan-limits');
  expect(before.status).toBe(200);
  expect(before.json).toMatchObject({
    limits: null,
    accounts: [
      { id: account, isDefault: true, limits: null },
      { id: other, isDefault: false, limits: null },
    ],
  });

  const [mine, theirs] = [h.connect(owner), h.connect(stranger)];
  await Promise.all([mine.opened, theirs.opened]);
  const pushes = (client: typeof mine): Array<unknown> =>
    client.received.filter((m) => m.type === 'rowUpdated' && m.kind === 'planLimits');

  notePlanLimits(account, report(0.34));
  notePlanLimits(account, report(0.34));
  await planLimitsSettled();
  const pushed = await mine.next((m) => m.type === 'rowUpdated' && m.kind === 'planLimits');
  expect(pushed.row).toMatchObject({
    fiveHour: { percent: 0, resetsAt: '2026-11-01T12:00:00.000Z' },
    sevenDay: { percent: 34, resetsAt: '2026-11-05T09:00:00.000Z' },
  });
  expect(pushed.accountId).toBe(account);
  const served = await h.api(owner, 'GET', '/api/v1/plan-limits');
  expect(served.json).toMatchObject({
    limits: pushed.row,
    accounts: [
      { id: account, limits: pushed.row },
      { id: other, limits: null },
    ],
  });

  notePlanLimits(account, report(0.35));
  await planLimitsSettled();
  await mine.next((m) => m.kind === 'planLimits' && m.row.sevenDay.percent === 35);
  expect(pushes(mine)).toHaveLength(2);
  expect(pushes(theirs)).toHaveLength(0);
  expect((await h.api(stranger, 'GET', '/api/v1/plan-limits')).json).toMatchObject({
    limits: null,
    accounts: [{ limits: null }],
  });
  await Promise.all([mine.close(), theirs.close()]);
});

// High tier (the recorder decides which reports become the estimator's samples). Bug caught: a
// failed fiveHour history write that skipped the sevenDay write behind it, or that took the
// account's own figures or the push down with it.
test('a failing history write for one window leaves the other window, the account figures and the push', async () => {
  const { notePlanLimits, planLimitsSettled } = await import('../modules/claude/planLimits');
  const { listReports } = await import('../modules/claude/planLimitHistory');
  const { sequelize } = await import('../database/models');
  const owner = await h.newUser();
  const account = await h.newAccount(owner);
  const client = h.connect(owner);
  await client.opened;
  // A trigger that refuses this account's fiveHour rows stands in for a database failure.
  await sequelize.query(
    `CREATE FUNCTION "refuseFiveHour"() RETURNS trigger LANGUAGE plpgsql AS
     $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
  );
  await sequelize.query(
    `CREATE TRIGGER "refuseFiveHour" BEFORE INSERT ON "planLimitReports"
       FOR EACH ROW WHEN (NEW."accountId" = ${account} AND NEW."window" = 'fiveHour')
       EXECUTE FUNCTION "refuseFiveHour"()`,
  );
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    notePlanLimits(account, report(0.34));
    await planLimitsSettled();
    expect(logged.mock.calls[0]?.[0]).toBe(
      `Recording the fiveHour window for account ${account} failed`,
    );
  } finally {
    logged.mockRestore();
    await sequelize.query('DROP TRIGGER "refuseFiveHour" ON "planLimitReports"');
    await sequelize.query('DROP FUNCTION "refuseFiveHour"()');
  }
  expect(
    (await listReports(account, 10)).map(({ window, percent }) => ({ window, percent })),
  ).toEqual([{ window: 'sevenDay', percent: 34 }]);
  const pushed = await client.next((m) => m.type === 'rowUpdated' && m.kind === 'planLimits');
  expect(pushed.row).toMatchObject({ sevenDay: { percent: 34 } });
  const served = await h.api(owner, 'GET', '/api/v1/plan-limits');
  expect(served.json).toMatchObject({ accounts: [{ id: account, limits: pushed.row }] });
  await client.close();
});
