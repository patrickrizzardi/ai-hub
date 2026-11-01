import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 24 (hubSettings, the hub's one settings row).
 */

const step: Step = {
  // Bug caught: no row to read (every read of the settings fails), a second row that makes "the"
  // settings ambiguous, or a value stored before the owner set one.
  afterUp: async (db) => {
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

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"hubSettings"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
