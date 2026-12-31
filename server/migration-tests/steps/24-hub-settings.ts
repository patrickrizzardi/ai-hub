import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 24 (hubSettings, the hub's one settings row).
 */

const step: Step = {
  afterUp: async function highSettingsRowMissingOrDuplicatedOrValuePreset(db) {
    expect(await db.one('SELECT * FROM "hubSettings"')).toMatchObject({
      id: 1,
      maxRunningSessions: null,
      waitTimeoutSeconds: null,
      runNudgeSeconds: null,
      contextNudgeTokens: null,
      stallSeconds: null,
    });
    expect(await db.count('SELECT count(*)::int AS "n" FROM "hubSettings"')).toBe(1);
    expect(await db.refused('INSERT INTO "hubSettings" ("id") VALUES (2)')).toBe(true);
    expect(await db.refused('INSERT INTO "hubSettings" DEFAULT VALUES')).toBe(true);
  },

  afterDown: async function highRollbackLeavesTableBehind(db) {
    expect(await db.rows(`SELECT to_regclass('"hubSettings"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
