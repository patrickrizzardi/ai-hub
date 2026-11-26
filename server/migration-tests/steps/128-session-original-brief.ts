import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 128 (sessions.originalBrief, the dispatch text a hand-off successor is given). High tier
 * (migration): a session from before it has no brief, so its successor is told none is recorded; the
 * brief is stored byte for byte, whitespace and all; and the down drops the column and keeps the rest
 * of the row.
 */

const fixture = { user: 0, before: '' };

const briefOf = `SELECT "originalBrief" FROM "sessions" WHERE "id" = $1`;

// leading and trailing blank lines and a tab: a brief is stored as given, never trimmed
const brief = '\n  Build the thing.\n\tKeep “quotes” and \\ backslashes.\n\n';

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'original-brief');
    const account = await newAccount(db, fixture.user);
    fixture.before = await newSession(db, { accountId: account, userId: fixture.user });
  },

  // Bug caught: an existing session given a brief it never had; a brief not stored as written.
  afterUp: async (db) => {
    expect(await db.one(briefOf, [fixture.before])).toEqual({ originalBrief: null });
    await db.probe(async (queries) => {
      await queries.rows(`UPDATE "sessions" SET "originalBrief" = $2 WHERE "id" = $1`, [
        fixture.before,
        brief,
      ]);
      expect(await queries.one(briefOf, [fixture.before])).toEqual({ originalBrief: brief });
    });
  },

  // Bug caught: the down changing the row along with dropping the column.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions' AND "column_name" = 'originalBrief'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "userId" FROM "sessions" WHERE "id" = $1`, [fixture.before]),
    ).toEqual({ userId: fixture.user });
  },
};

export default step;
