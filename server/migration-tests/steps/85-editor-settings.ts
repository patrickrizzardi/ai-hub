import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 85 (editorSettings, each user's Editor settings), over a user from before it. High tier
 * (migration). A pure add: no row is written for an existing user, a stored value is a JSON object,
 * and the row goes with its user.
 */

const fixture = { user: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
  },

  // Bug caught: a row made for every user at migrate time (the hub would read stored settings
  // nobody chose), a check that lets a non-object in (every editor's seed would fail on it), a row
  // for a user that does not exist, or a user's delete that leaves the row behind.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "editorSettings"')).toBe(0);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`INSERT INTO "editorSettings" ("userId", "settings") VALUES ($1, '[]')`, [
          fixture.user,
        ]),
      ).toBe('editorSettings_settings_check');
      expect(await q.refusal(`INSERT INTO "editorSettings" ("userId") VALUES (-1)`)).toBe(
        'editorSettings_user_fkey',
      );
      await q.rows(`INSERT INTO "editorSettings" ("userId") VALUES ($1)`, [fixture.user]);
      expect(
        await q.one(`SELECT "settings" FROM "editorSettings" WHERE "userId" = $1`, [fixture.user]),
      ).toEqual({ settings: {} });
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "editorSettings"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"editorSettings"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
