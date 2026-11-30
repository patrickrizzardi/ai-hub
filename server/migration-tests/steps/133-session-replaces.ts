import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 133 (sessions.replacesSessionId, the session a replacement dispatch took over from).
 * High tier (migration; a wrong link makes a hand-off carry a stranger's conversation): existing
 * sessions replace none, a replaced session of another user is refused by the database, and deleting
 * the replaced session keeps the new one with the link cleared.
 */

const fixture = { users: [0, 0], sessions: ['', '', ''] };

const step: Step = {
  seed: async (db) => {
    for (const i of [0, 1] as const) {
      fixture.users[i] = await newUser(db, `replaces-${i}`);
    }
    const [owner = 0, other = 0] = fixture.users;
    const account = await newAccount(db, owner);
    fixture.sessions = [
      await newSession(db, { accountId: account, userId: owner }),
      await newSession(db, { accountId: account, userId: owner }),
      await newSession(db, { accountId: await newAccount(db, other), userId: other }),
    ];
  },

  // Bug caught: an existing session given a link; a replaced session of another user accepted; a
  // delete of the replaced session blocked or taking the new session with it.
  afterUp: async (db) => {
    const [replacement = '', replaced = '', foreign = ''] = fixture.sessions;
    const link = `SELECT "replacesSessionId" AS "to" FROM "sessions" WHERE "id" = $1`;
    expect(await db.one(link, [replacement])).toEqual({ to: null });
    await db.probe(async (queries) => {
      const point = `UPDATE "sessions" SET "replacesSessionId" = $1 WHERE "id" = $2`;
      expect(await queries.refusal(point, [foreign, replacement])).toBe('sessions_replaces_fkey');
      expect(await queries.refusal(point, [replaced, replacement])).toBeNull();
      expect(await queries.one(link, [replacement])).toEqual({ to: replaced });
      await queries.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [replaced]);
      expect(await queries.one(link, [replacement])).toEqual({ to: null });
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions' AND "column_name" = 'replacesSessionId'`,
      ),
    ).toBe(0);
  },
};

export default step;
