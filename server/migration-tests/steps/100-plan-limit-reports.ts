import { expect } from 'bun:test';
import { newAccount, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 100 (planLimitReports: the history of an account's plan-limit windows), over an account
 * from before it. High tier (migration; data integrity): the checks are what keep a report to the
 * two windows the estimator reads and to a percent it can divide by, and the key is what takes an
 * account's reports with it. A pure add: no row is lost or rewritten, which the chain's judgement
 * of the up shows with no declaration here.
 */

const fixture = { account: 0 };

const REPORT = `INSERT INTO "planLimitReports" ("accountId", "window", "percent", "resetsAt", "measuredAt")
  VALUES ($1, $2, $3, $4, now())`;

const step: Step = {
  seed: async (db) => {
    fixture.account = await newAccount(db, await newUser(db, 'plan-limit-reports'));
  },

  // Bug caught: history invented at migrate time; a window other than the two the CLI reports, a
  // percent outside 0 to 100, or a report on no account let in; a report that cannot say its reset
  // is unknown; an account's delete that leaves its reports.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "planLimitReports"')).toBe(0);
    const { account } = fixture;
    await db.probe(async (q) => {
      expect(await q.refusal(REPORT, [account, 'oneDay', 10, null])).toBe(
        'planLimitReports_window_check',
      );
      expect(await q.refusal(REPORT, [account, 'sevenDay', 101, null])).toBe(
        'planLimitReports_percent_check',
      );
      expect(await q.refusal(REPORT, [account, 'fiveHour', -1, null])).toBe(
        'planLimitReports_percent_check',
      );
      expect(await q.refusal(REPORT, [account + 1_000_000, 'sevenDay', 1, null])).toBe(
        'planLimitReports_accountId_fkey',
      );
      expect(await q.refusal(REPORT, [account, 'sevenDay', 0, null])).toBeNull();
      expect(await q.refusal(REPORT, [account, 'fiveHour', 100, new Date()])).toBeNull();
      await q.rows(`DELETE FROM "accounts" WHERE "id" = $1`, [account]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "planLimitReports"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name = 'planLimitReports'`,
      ),
    ).toBe(0);
  },
};

export default step;
