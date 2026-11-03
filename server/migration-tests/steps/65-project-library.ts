import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 65 (rules.projectId and runbooks.projectId), over a user with a project, a rule and a
 * runbook from before it, and a second user with a project of their own. High tier for the key:
 * it is what keeps an item in its own user's project and takes a project's items with it when the
 * project goes. Adds columns, keys and indexes only, so it declares nothing.
 */

const fixture = { user: 0, other: 0, project: 0, theirs: 0, rule: 0, runbook: 0 };

const newProject = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [userId, name, `/workspaces/${crypto.randomUUID()}`],
  );

const hasColumn = async (db: Db, table: string): Promise<boolean> =>
  (await db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = $1 AND column_name = 'projectId'`,
    [table],
  )) === 1;

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.project = await newProject(db, fixture.user, 'mine');
    fixture.theirs = await newProject(db, fixture.other, 'theirs');
    fixture.rule = await db.id(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES ($1, 'Before', 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
      [fixture.user],
    );
    fixture.runbook = await db.id(
      `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
       VALUES ($1, 'Before', 'd', 'c', now(), now())`,
      [fixture.user],
    );
  },

  // Bug caught: items from before the column given a project (they would leave every agent that
  // has them); an item naming another user's project; a project's delete leaving its items behind.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT "projectId" FROM "rules" WHERE "id" = $1
         UNION ALL SELECT "projectId" FROM "runbooks" WHERE "id" = $2`,
        [fixture.rule, fixture.runbook],
      ),
    ).toEqual([{ projectId: null }, { projectId: null }]);
    await db.probe(async (q) => {
      expect([
        await q.refusal(`UPDATE "rules" SET "projectId" = $1 WHERE "id" = $2`, [
          fixture.theirs,
          fixture.rule,
        ]),
        await q.refusal(`UPDATE "runbooks" SET "projectId" = $1 WHERE "id" = $2`, [
          fixture.theirs,
          fixture.runbook,
        ]),
      ]).toEqual(['rules_project_fkey', 'runbooks_project_fkey']);
      await q.rows(`UPDATE "rules" SET "projectId" = $1 WHERE "id" = $2`, [
        fixture.project,
        fixture.rule,
      ]);
      await q.rows(`UPDATE "runbooks" SET "projectId" = $1 WHERE "id" = $2`, [
        fixture.project,
        fixture.runbook,
      ]);
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(
          `SELECT (SELECT count(*) FROM "rules" WHERE "id" = $1)
                + (SELECT count(*) FROM "runbooks" WHERE "id" = $2) AS "n"`,
          [fixture.rule, fixture.runbook],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a column behind.
  afterDown: async (db) => {
    expect([await hasColumn(db, 'rules'), await hasColumn(db, 'runbooks')]).toEqual([false, false]);
  },
};

export default step;
