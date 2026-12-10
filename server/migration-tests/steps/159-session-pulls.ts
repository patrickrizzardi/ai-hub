import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0, session: '' };

const insertPull = async (q: Queries, prNumber: number): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "sessionPulls" ("userId", "projectId", "prNumber", "sessionId")
     VALUES ($1, $2, $3, $4)`,
    [fixture.user, fixture.project, prNumber, fixture.session],
  );

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'session pulls');
    fixture.project = await newProject(db, fixture.user, 'session pulls project');
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
  },

  // High: a second opener for one pull request (the key that keeps the first opener when a retried
  // pr_create records again), a number below 1, and rows that outlive
  // their session.
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertPull(q, 7)).toBeNull();
      expect(await insertPull(q, 7)).toBe('sessionPulls_pkey');
      expect(await insertPull(q, 0)).toBe('sessionPulls_prNumber_check');
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [fixture.session]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "sessionPulls" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves the table behind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'sessionPulls'`,
      ),
    ).toBe(0);
  },
};

export default step;
