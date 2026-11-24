import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 125 (users.allPausedAt, the owner's pause of every session). High tier (migration; it
 * decides whether a user's sessions may run): a user from before it reads as not paused, the time is
 * stored and read back, and the down drops the column and leaves the user.
 */

const fixture = { user: 0 };

const timeOf = `SELECT "allPausedAt" FROM "users" WHERE "id" = $1`;

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'all-paused');
  },

  // Bug caught: an existing user starting out paused (every session of theirs would be held); a time
  // that is not stored as written.
  afterUp: async (db) => {
    expect(await db.one(timeOf, [fixture.user])).toEqual({ allPausedAt: null });
    await db.probe(async (queries) => {
      await queries.rows(`UPDATE "users" SET "allPausedAt" = now() WHERE "id" = $1`, [
        fixture.user,
      ]);
      expect((await queries.one(timeOf, [fixture.user]))['allPausedAt']).toBeInstanceOf(Date);
    });
  },

  // Bug caught: the down removing the user along with the column.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'users' AND "column_name" = 'allPausedAt'`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "users" WHERE "id" = ${fixture.user}`),
    ).toBe(1);
  },
};

export default step;
