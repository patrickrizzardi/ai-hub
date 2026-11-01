import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 19 (sessionRuleInjections, the record of which glob-triggered rules a session was
 * sent), over two users' sessions and rules and one session from before sessions had owners.
 */

const fixture = {
  users: [0, 0],
  rules: [0, 0],
  sessions: ['', ''],
  ownerless: '',
};
let sessionsBeforeDown = 0;

const record = async (
  q: Queries,
  session: string,
  rule: number,
  user: number,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "sessionRuleInjections" ("sessionId", "ruleId", "userId", "createdAt")
     VALUES ($1, $2, $3, now())`,
    [session, rule, user],
  );

const recorded = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "sessionRuleInjections" WHERE "sessionId" = ANY($1)`, [
    [...fixture.sessions, fixture.ownerless],
  ]);

const countSessions = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "sessions"`);

const step: Step = {
  seed: async (db) => {
    let account = 0;
    for (const i of [0, 1] as const) {
      const user = await newUser(db, `u${i}`);
      fixture.users[i] = user;
      account = await newAccount(db, user);
      fixture.rules[i] = await db.id(
        `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
         VALUES ($1, 'r', 'd', 'c', '{"by":"GLOB","globs":["**/*.ts"]}', now(), now())`,
        [user],
      );
      fixture.sessions[i] = await newSession(db, { accountId: account, userId: user });
    }
    fixture.ownerless = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "sessions" ("id", "accountId", "createdAt", "updatedAt")
       VALUES ($1, $2, now(), now())`,
      [fixture.ownerless, account],
    );
  },

  afterUp: async (db) => {
    const [u0 = 0, u1 = 0] = fixture.users;
    const [r0 = 0, r1 = 0] = fixture.rules;
    const [s0 = '', s1 = ''] = fixture.sessions;
    await db.probe(async (q) => {
      // Bug caught: a second row for the same session and rule accepted (the once-per-session
      // record is the primary key), or a row naming one user's rule in another user's session, or
      // in a session with no owner, accepted, which would let one user's rule be recorded as sent
      // to someone else.
      expect(await record(q, s0, r0, u0)).toBeNull();
      expect(await record(q, s0, r0, u0)).not.toBeNull();
      for (const [session, rule, user] of [
        [s0, r1, u1],
        [s0, r1, u0],
        [fixture.ownerless, r0, u0],
      ] as const) {
        expect(await record(q, session, rule, user)).not.toBeNull();
      }
      expect(await recorded(q)).toBe(1);

      // Bug caught: a deleted session or rule leaving its rows behind (or blocking the delete).
      expect(await record(q, s1, r1, u1)).toBeNull();
      expect(await recorded(q)).toBe(2);
      await q.rows(`DELETE FROM "rules" WHERE "id" = $1`, [r1]);
      expect(await recorded(q)).toBe(1);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [s0]);
      expect(await recorded(q)).toBe(0);
    });
  },

  beforeDown: async (db) => {
    sessionsBeforeDown = await countSessions(db);
  },

  // Bug caught: a down migration that fails, loses a session, or leaves the sessions (id, userId)
  // key behind.
  afterDown: async (db) => {
    expect(await countSessions(db)).toBe(sessionsBeforeDown);
    expect(
      await db.rows(`SELECT 1 FROM "pg_constraint" WHERE "conname" = 'sessions_id_userId_key'`),
    ).toEqual([]);
  },
};

export default step;
