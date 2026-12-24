import { expect } from 'bun:test';
import type { Db } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const tableCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.tables
      WHERE table_name IN ('githubPullHolds', 'githubPullSyncFailures')`,
  );

const failedChecksColumnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'githubPulls' AND column_name = 'ciFailedChecks'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'pull panel fields');
    fixture.project = await newProject(db, fixture.user, 'pull panel fields project');
    await db.rows(
      `INSERT INTO "githubPulls" ("projectId", "userId", "number", "state", "updatedAt", "ciStatus", "ciFailed")
       VALUES ($1, $2, 9, 'open', now(), 'fail', 2)`,
      [fixture.project, fixture.user],
    );
  },

  afterUp: async (db) => {
    expect(await tableCount(db)).toBe(2);
    expect(await failedChecksColumnCount(db)).toBe(1);
    const pull = await db.one(
      `SELECT "ciFailedChecks", "ciFailed" FROM "githubPulls" WHERE "projectId" = $1 AND "number" = 9`,
      [fixture.project],
    );
    expect(pull['ciFailedChecks']).toEqual([]);
    expect(pull['ciFailed']).toBe(2);
  },

  afterDown: async (db) => {
    expect(await tableCount(db)).toBe(0);
    expect(await failedChecksColumnCount(db)).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "githubPulls" WHERE "projectId" = $1`, [
        fixture.project,
      ]),
    ).toBe(1);
  },
};

export default step;
