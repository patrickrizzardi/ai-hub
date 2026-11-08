import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 87 (authSessions, the hub's sign-in sessions), over a user from before it. High tier
 * (migration; authentication): the constraints are what keep one token from naming two sessions, a
 * session from outliving its user, and a raw token from being stored where its hash belongs. A pure
 * add: no row is lost or rewritten, which the chain's judgement of the up shows with no
 * declaration here.
 */

const fixture = { user: 0 };

// A 32-byte hash as Postgres takes it in a bind parameter.
const hash = (fill: number): Buffer => Buffer.alloc(32, fill);

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
  },

  // Bug caught: sessions made for existing users at migrate time (every one would be a sign-in
  // nobody did), two sessions on one token hash (a lookup could return either user), a value that
  // is not a SHA-256 (a raw token stored by mistake), a session for a user that does not exist, or
  // a user's delete that leaves their sessions signed in.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "authSessions"')).toBe(0);
    await db.probe(async (q) => {
      const insert = `INSERT INTO "authSessions" ("userId", "tokenHash", "expiresAt")
                      VALUES ($1, $2, now() + interval '30 days')`;
      expect(await q.refusal(insert, [fixture.user, hash(1)])).toBeNull();
      expect(await q.refusal(insert, [fixture.user, hash(1)])).toBe('authSessions_tokenHash_key');
      expect(await q.refusal(insert, [fixture.user, Buffer.from('a-raw-token')])).toBe(
        'authSessions_tokenHash_check',
      );
      expect(await q.refusal(insert, [-1, hash(2)])).toBe('authSessions_user_fkey');
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "authSessions"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"authSessions"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
