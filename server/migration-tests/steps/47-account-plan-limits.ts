import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 47 (accounts.planLimits), over an account written before it.
 */

const fixture = { userId: 0, accountId: 0 };

const column = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "data_type" FROM "information_schema"."columns"
     WHERE "table_name" = 'accounts' AND "column_name" = 'planLimits'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.userId = await newUser(db, 'owner');
    fixture.accountId = await newAccount(db, fixture.userId);
  },

  afterUp: async function highLimitsColumnNotNullOrNotJsonb(db) {
    expect(await column(db)).toEqual([{ is_nullable: 'YES', data_type: 'jsonb' }]);
    expect(
      await db.rows(`SELECT "planLimits" FROM "accounts" WHERE "id" = $1`, [fixture.accountId]),
    ).toEqual([{ planLimits: null }]);
    // a stored report, which the reverse pass then rolls back over
    await db.rows(`UPDATE "accounts" SET "planLimits" = $1 WHERE "id" = $2`, [
      JSON.stringify({
        fiveHour: null,
        sevenDay: { percent: 34, resetsAt: null },
        measuredAt: 'x',
      }),
      fixture.accountId,
    ]);
  },

  afterDown: async function highDownLosesAccountOrLeavesColumn(db) {
    expect(await column(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "accounts" WHERE "userId" = $1`, [
        fixture.userId,
      ]),
    ).toBe(1);
  },
};

export default step;
