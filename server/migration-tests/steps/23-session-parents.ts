import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 23 (sessions.parentSessionId, which session dispatched which), over two users' sessions
 * and one session from before sessions had owners.
 */

const fixture = {
  users: [0, 0],
  accounts: [0, 0],
  roots: ['', ''],
  ownerless: '',
};
let sessionsBeforeDown = 0;

// Inserts a session; returns the constraint or error that refused it, or null.
const insertSession = async (
  q: Queries,
  { id, user, account, parent }: { id: string; user: number; account: number; parent: string },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "parentSessionId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), now())`,
    [id, account, user, parent],
  );

const parentOf = async (q: Queries, id: string): Promise<unknown> =>
  (await q.one(`SELECT "parentSessionId" FROM "sessions" WHERE "id" = $1`, [id]))[
    'parentSessionId'
  ];

const countSessions = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "sessions"`);

const step: Step = {
  seed: async (db) => {
    for (const i of [0, 1] as const) {
      const user = await newUser(db, `p${i}`);
      fixture.users[i] = user;
      fixture.accounts[i] = await newAccount(db, user);
      fixture.roots[i] = await newSession(db, { accountId: fixture.accounts[i], userId: user });
    }
    fixture.ownerless = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "sessions" ("id", "accountId", "createdAt", "updatedAt")
       VALUES ($1, $2, now(), now())`,
      [fixture.ownerless, fixture.accounts[0]],
    );
  },

  // Bug caught: existing sessions given a parent, a child accepted under another user's session or
  // under a session with no owner (an agent could then address a session across users), or a
  // deleted parent taking its children's history with it (or blocking the delete).
  afterUp: async (db) => {
    const [u0 = 0, u1 = 0] = fixture.users;
    const [a0 = 0, a1 = 0] = fixture.accounts;
    const [root0 = '', root1 = ''] = fixture.roots;
    expect(await parentOf(db, root0)).toBeNull();
    await db.probe(async (q) => {
      const child = crypto.randomUUID();
      expect(
        await insertSession(q, { id: child, user: u0, account: a0, parent: root0 }),
      ).toBeNull();
      expect(await parentOf(q, child)).toBe(root0);
      const other = { id: crypto.randomUUID(), user: u0, account: a0 };
      expect(await insertSession(q, { ...other, parent: root1 })).not.toBeNull();
      expect(await insertSession(q, { ...other, parent: fixture.ownerless })).not.toBeNull();
      expect(await insertSession(q, { ...other, user: u1, parent: root0 })).not.toBeNull();

      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [root0]);
      expect(await parentOf(q, child)).toBeNull();
    });
    // the second user's own child is accepted
    await db.probe(async (q) => {
      const child = crypto.randomUUID();
      expect(
        await insertSession(q, { id: child, user: u1, account: a1, parent: root1 }),
      ).toBeNull();
      expect(await parentOf(q, child)).toBe(root1);
    });
  },

  beforeDown: async (db) => {
    sessionsBeforeDown = await countSessions(db);
  },

  // Bug caught: a down migration that fails or loses a session, or leaves the column behind.
  afterDown: async (db) => {
    expect(await countSessions(db)).toBe(sessionsBeforeDown);
    expect(
      await db.rows(
        `SELECT 1 FROM "information_schema"."columns"
         WHERE "table_name" = 'sessions' AND "column_name" = 'parentSessionId'`,
      ),
    ).toEqual([]);
  },
};

export default step;
