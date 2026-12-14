import { expect } from 'bun:test';
import type { Db } from '../db';
import { newAccount, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const wokenHeadOfPullSeven = async (db: Db): Promise<unknown> =>
  (
    await db.one(
      `SELECT "ciWokenHeadSha" FROM "sessionPulls" WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = 7`,
      [fixture.user, fixture.project],
    )
  )['ciWokenHeadSha'];

const columnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'sessionPulls' AND column_name = 'ciWokenHeadSha'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'ci woken head');
    fixture.project = await newProject(db, fixture.user, 'ci woken head project');
    const session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    await db.rows(
      `INSERT INTO "sessionPulls" ("userId", "projectId", "prNumber", "sessionId")
       VALUES ($1, $2, 7, $3)`,
      [fixture.user, fixture.project, session],
    );
  },

  afterUp: async (db) => {
    expect(await columnCount(db)).toBe(1);
    expect(await wokenHeadOfPullSeven(db)).toBeNull();
  },

  afterDown: async (db) => {
    expect(await columnCount(db)).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "sessionPulls" WHERE "userId" = $1 AND "prNumber" = 7`,
        [fixture.user],
      ),
    ).toBe(1);
  },
};

export default step;
