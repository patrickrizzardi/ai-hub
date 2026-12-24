import { expect } from 'bun:test';
import type { Db } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const tableCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.tables
      WHERE table_name IN ('githubPulls', 'githubPullSyncs')`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'github pulls');
    fixture.project = await newProject(db, fixture.user, 'github pulls project');
  },

  afterUp: async (db) => {
    expect(await tableCount(db)).toBe(2);
    await db.rows(
      `INSERT INTO "githubPulls" ("projectId", "userId", "number", "state", "updatedAt")
       VALUES ($1, $2, 7, 'open', now())`,
      [fixture.project, fixture.user],
    );
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "githubPulls"`)).toBeGreaterThan(0);
  },

  afterDown: async (db) => {
    expect(await tableCount(db)).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "projects" WHERE "id" = $1`, [
        fixture.project,
      ]),
    ).toBe(1);
  },
};

export default step;
