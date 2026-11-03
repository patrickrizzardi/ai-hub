import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 61 (sessions.contextNudgedAt), over a session written before it. Adds a nullable column
 * with no default, so it declares nothing.
 */

const MIGRATION = '61-session-context-nudged';
const fixture = { owner: 0, session: '' };

const nudgedColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "data_type" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'contextNudgedAt'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    const accountId = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId, userId: fixture.owner });
  },

  // Bug caught: a NOT NULL column or one with a default, so a session from before it reads as
  // already nudged and a large context is never asked to wrap up, or an insert that names no
  // nudge time fails.
  afterUp: async (db) => {
    expect(await nudgedColumn(db)).toEqual([
      { is_nullable: 'YES', data_type: 'timestamp with time zone' },
    ]);
    expect(
      await db.rows(`SELECT "contextNudgedAt" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ contextNudgedAt: null }]);
  },

  // Bug caught: a rollback that leaves the column or loses the session, or an up after it that
  // brings a nudge time back on a session that had none.
  afterDown: async (db) => {
    expect(await nudgedColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(1);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "contextNudgedAt" FROM "sessions" WHERE "userId" = $1`, [
          fixture.owner,
        ]),
      ).toEqual([{ contextNudgedAt: null }]);
    });
  },
};

export default step;
