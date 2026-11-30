import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 133 (hubSettings.autoNameSessions added). High tier (migration). It changes no existing
 * row: the hub's one settings row must read the new setting as "not stored" (null), so the
 * environment or the default (off) applies and no Haiku call is made until the owner turns it on.
 * It declares nothing, since nothing existing is dropped or rewritten.
 */

const columnCount = async (count: (sql: string) => Promise<number>): Promise<number> =>
  count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'hubSettings' AND column_name = 'autoNameSessions'`,
  );

const step: Step = {
  // Bug caught: the settings row lost, or the new setting reading as stored (true or false) instead
  // of null, which would switch the paid feature on or pin it off for an owner who never chose.
  afterUp: async (db) => {
    expect(await columnCount((sql) => db.count(sql))).toBe(1);
    expect(await db.rows(`SELECT "autoNameSessions" FROM "hubSettings"`)).toEqual([
      { autoNameSessions: null },
    ]);
  },

  // Bug caught: a rollback that leaves the column behind, or loses the settings row.
  afterDown: async (db) => {
    expect(await columnCount((sql) => db.count(sql))).toBe(0);
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "hubSettings"`)).toBe(1);
  },
};

export default step;
