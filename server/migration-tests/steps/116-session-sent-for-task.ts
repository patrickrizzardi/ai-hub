import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 116 (sessions.sentForTaskId, the card a dispatched session was sent for). High tier
 * (it decides which card a session may read): existing sessions get none, a card of another user is
 * refused by the database, and deleting a card keeps the session.
 */

const fixture = { users: [0, 0], session: '' };

const step: Step = {
  seed: async (db) => {
    for (const i of [0, 1] as const) {
      fixture.users[i] = await newUser(db, `sent-for-${i}`);
    }
    const [owner = 0] = fixture.users;
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, owner),
      userId: owner,
    });
  },

  // Bug caught: an existing session given a card; a session pointed at another user's card (it would
  // read it); a card delete blocked or taking the session with it.
  afterUp: async (db) => {
    const [owner = 0, other = 0] = fixture.users;
    const sentFor = `SELECT "sentForTaskId" AS "card" FROM "sessions" WHERE "id" = $1`;
    expect(await db.one(sentFor, [fixture.session])).toEqual({ card: null });
    await db.probe(async (queries) => {
      const mine = await queries.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Mine')`, [
        owner,
      ]);
      const theirs = await queries.id(
        `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Theirs')`,
        [other],
      );
      const point = `UPDATE "sessions" SET "sentForTaskId" = $1 WHERE "id" = $2`;
      expect(await queries.refusal(point, [theirs, fixture.session])).toBe(
        'sessions_sentForTask_fkey',
      );
      expect(await queries.refusal(point, [mine, fixture.session])).toBeNull();
      await queries.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [mine]);
      expect(await queries.one(sentFor, [fixture.session])).toEqual({ card: null });
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions' AND "column_name" = 'sentForTaskId'`,
      ),
    ).toBe(0);
  },
};

export default step;
