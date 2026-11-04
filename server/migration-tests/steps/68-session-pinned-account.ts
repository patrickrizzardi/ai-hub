import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 68 (sessions.pinnedAccountId), over a session written before it, of a user with two
 * accounts, and a second user with an account of their own. Adds a nullable column, its key and
 * an index, so it declares nothing. High tier (a migration, and the key that keeps a session on its
 * own user's accounts).
 */

const MIGRATION = '68-session-pinned-account';
const fixture = { owner: 0, ran: 0, spare: 0, stranger: 0, theirs: 0, session: '' };

const pinColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "data_type" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'pinnedAccountId'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.ran = await newAccount(db, fixture.owner);
    fixture.spare = await newAccount(db, fixture.owner);
    fixture.stranger = await newUser(db, 'stranger');
    fixture.theirs = await newAccount(db, fixture.stranger);
    fixture.session = await newSession(db, { accountId: fixture.ran, userId: fixture.owner });
  },

  // Bug caught: a NOT NULL column or one with a default, so a session from before it reads as
  // pinned; a key without userId, so a session is pinned to another user's account; a delete of
  // the pinned account that takes the session (or its owner) with it instead of dropping the pin.
  afterUp: async (db) => {
    expect(await pinColumn(db)).toEqual([{ is_nullable: 'YES', data_type: 'bigint' }]);
    expect(
      await db.rows(`SELECT "pinnedAccountId" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ pinnedAccountId: null }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "sessions" SET "pinnedAccountId" = $1 WHERE "id" = $2`, [
          fixture.theirs,
          fixture.session,
        ]),
      ).toBe('sessions_pinned_account_fkey');
      await q.rows(`UPDATE "sessions" SET "pinnedAccountId" = $1 WHERE "id" = $2`, [
        fixture.spare,
        fixture.session,
      ]);
      await q.rows(`DELETE FROM "accounts" WHERE "id" = $1`, [fixture.spare]);
      expect(
        await q.rows(
          `SELECT "pinnedAccountId", "userId", "accountId" FROM "sessions" WHERE "id" = $1`,
          [fixture.session],
        ),
      ).toEqual([{ pinnedAccountId: null, userId: fixture.owner, accountId: fixture.ran }]);
    });
  },

  // Bug caught: a rollback that leaves the column or loses the session, or an up after it that
  // brings a pin back on a session that had none.
  afterDown: async (db) => {
    expect(await pinColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "id" = $1`, [
        fixture.session,
      ]),
    ).toBe(1);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "pinnedAccountId" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
      ).toEqual([{ pinnedAccountId: null }]);
    });
  },
};

export default step;
