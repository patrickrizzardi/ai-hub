import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 58 (sessions.deliveredLibrary), over a session written before it. Adds a nullable
 * column only, so it declares nothing.
 */

const MIGRATION = '58-session-delivered-library';
const fixture = { owner: 0, session: '' };

const column = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default", "data_type" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'deliveredLibrary'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    const accountId = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId, userId: fixture.owner });
  },

  // Bug caught: a column that is NOT NULL or has a default, so a session from before it is given a
  // record of what its agent was told that is not true, and its next message sends no note for
  // edits it never saw (null is what says "not recorded yet").
  afterUp: async (db) => {
    expect(await column(db)).toEqual([
      { is_nullable: 'YES', column_default: null, data_type: 'jsonb' },
    ]);
    expect(
      await db.rows(`SELECT "deliveredLibrary" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ deliveredLibrary: null }]);
  },

  // Bug caught: a rollback that leaves the column or loses the session, or an up after it that
  // gives the session a record.
  afterDown: async (db) => {
    expect(await column(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(1);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "deliveredLibrary" FROM "sessions" WHERE "id" = $1`, [
          fixture.session,
        ]),
      ).toEqual([{ deliveredLibrary: null }]);
    });
  },
};

export default step;
