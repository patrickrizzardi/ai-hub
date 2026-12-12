import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 165 (drops sessions.ownerReply, 157's cached model reading of a session's last reply),
 * over a session row from before it. High tier (migration; data integrity): the session must
 * survive the drop, and the down must bring the column back as 157 made it, every row null and the
 * check refusing a value outside waiting, done and unknown. A stored verdict is lost on purpose,
 * so the step declares the column and its check by name.
 */

const fixture = { session: '' };

const step: Step = {
  declares: {
    columns: {
      'sessions.ownerReply': "the hub no longer has a model read a session's last reply",
    },
    constraints: {
      'sessions.sessions_ownerReply_check': 'goes with the column it checked',
    },
  },

  seed: async (db) => {
    const owner = await newUser(db, 'owner');
    const account = await newAccount(db, owner);
    fixture.session = await newSession(db, { accountId: account, userId: owner });
    await db.rows(`UPDATE "sessions" SET "ownerReply" = 'waiting' WHERE "id" = $1`, [
      fixture.session,
    ]);
  },

  // Bug caught: the column or its check left behind, or the session lost with them.
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'sessions' AND column_name = 'ownerReply'`,
      ),
    ).toBe(0);
    expect(await db.rows(`SELECT "id" FROM "sessions" WHERE "id" = $1`, [fixture.session])).toEqual(
      [{ id: fixture.session }],
    );
  },

  // Bug caught: a rollback that brings the column back with a value in old rows, or without the
  // check on its values.
  afterDown: async (db) => {
    expect(
      await db.rows(`SELECT "ownerReply" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ ownerReply: null }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "sessions" SET "ownerReply" = 'asking' WHERE "id" = $1`, [
          fixture.session,
        ]),
      ).toBe('sessions_ownerReply_check');
    });
  },
};

export default step;
