import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 60 (sessions.retired), over a session written before it. Adds a NOT NULL column with a
 * constant default, so it declares nothing.
 */

const MIGRATION = '60-session-retired';
const fixture = { owner: 0, session: '' };

const retiredColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'retired'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    const accountId = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId, userId: fixture.owner });
  },

  // Bug caught: a column that is nullable or has no default, so a session from before it, or one
  // written by an insert that names no flag, reads as neither live nor retired and drops out of
  // every filter of the Sessions list.
  afterUp: async (db) => {
    expect(await retiredColumn(db)).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
    expect(
      await db.rows(`SELECT "retired" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ retired: false }]);
  },

  // Bug caught: a rollback that leaves the column or loses the session, or an up after it that
  // brings a retired flag back on a session that had none.
  afterDown: async (db) => {
    expect(await retiredColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(1);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "retired" FROM "sessions" WHERE "userId" = $1`, [fixture.owner]),
      ).toEqual([{ retired: false }]);
    });
  },
};

export default step;
