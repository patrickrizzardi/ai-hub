import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 133 (hubSettings.autoNameSessions added). High tier (migration). It changes no existing
 * row: the hub's one settings row must read the new setting as "not stored" (null), so the
 * default (off) applies and no Haiku call is made until the owner turns it on.
 * It declares nothing, since nothing existing is dropped or rewritten.
 */

const COLUMN_COUNT = `SELECT count(*)::int AS "n" FROM information_schema.columns
  WHERE table_name = 'hubSettings' AND column_name = 'autoNameSessions'`;

const step: Step = {
  afterUp: async function highSettingsRowLostOrNewSettingReadsAsStoredInsteadOfNull(db) {
    expect(await db.count(COLUMN_COUNT)).toBe(1);
    expect(await db.rows(`SELECT "autoNameSessions" FROM "hubSettings"`)).toEqual([
      { autoNameSessions: null },
    ]);
  },

  afterDown: async function highRollbackLeavesColumnOrLosesSettingsRow(db) {
    expect(await db.count(COLUMN_COUNT)).toBe(0);
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "hubSettings"`)).toBe(1);
  },
};

export default step;
