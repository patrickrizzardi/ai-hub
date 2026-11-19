import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 117 (sessions.replacedBySessionId, the successor of a handed-off session). High tier
 * (a wrong pointer sends a dispatcher's wait to someone else's session): existing sessions get
 * none, a successor of another user is refused by the database, and deleting the successor keeps
 * the old session with the pointer cleared.
 */

const fixture = { users: [0, 0], sessions: ['', '', ''] };

const step: Step = {
  seed: async (db) => {
    for (const i of [0, 1] as const) {
      fixture.users[i] = await newUser(db, `replaced-by-${i}`);
    }
    const [owner = 0, other = 0] = fixture.users;
    const account = await newAccount(db, owner);
    fixture.sessions = [
      await newSession(db, { accountId: account, userId: owner }),
      await newSession(db, { accountId: account, userId: owner }),
      await newSession(db, { accountId: await newAccount(db, other), userId: other }),
    ];
  },

  // Bug caught: an existing session given a successor; a successor of another user accepted; a
  // delete of the successor blocked or taking the old session with it.
  afterUp: async (db) => {
    const [oldSession = '', successor = '', foreign = ''] = fixture.sessions;
    const pointer = `SELECT "replacedBySessionId" AS "to" FROM "sessions" WHERE "id" = $1`;
    expect(await db.one(pointer, [oldSession])).toEqual({ to: null });
    await db.probe(async (queries) => {
      const point = `UPDATE "sessions" SET "replacedBySessionId" = $1 WHERE "id" = $2`;
      expect(await queries.refusal(point, [foreign, oldSession])).toBe('sessions_replacedBy_fkey');
      expect(await queries.refusal(point, [successor, oldSession])).toBeNull();
      expect(await queries.one(pointer, [oldSession])).toEqual({ to: successor });
      await queries.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [successor]);
      expect(await queries.one(pointer, [oldSession])).toEqual({ to: null });
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions' AND "column_name" = 'replacedBySessionId'`,
      ),
    ).toBe(0);
  },
};

export default step;
