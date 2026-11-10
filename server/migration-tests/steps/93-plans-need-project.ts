import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 93 (every plan belongs to a project: boardPlans.projectId NOT NULL, and its key refuses
 * a project's delete while the project has plans), over a plan in a project from before it. High
 * tier (migration; data integrity): the up must refuse, changing nothing, while a plan has no
 * project rather than drop or rewrite it; a plan in a project must come through both ways with its
 * project; and deleting the user must still take the user's projects and plans with it. The up
 * changes no value, so it declares only the column whose nullability changes and the key it
 * redefines.
 */

const fixture = { owner: 0, project: 0, plan: 0 };

const MIGRATION = '93-plans-need-project';

const planIn = `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, $3)`;

const step: Step = {
  declares: {
    columns: { 'boardPlans.projectId': 'every plan belongs to a project: NOT NULL' },
    constraints: {
      'boardPlans.boardPlans_project_fkey':
        "a project's delete is refused while it has plans, instead of nulling their project",
    },
  },

  // Bug caught: an up that runs over a plan with no project, so NOT NULL fails with a bare error
  // or the plan is silently dropped or moved, instead of the up refusing and naming the count.
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.project = await newProject(db, fixture.owner);
    fixture.plan = await db.id(planIn, [fixture.owner, fixture.project, 'Kept']);
    await db.probe(async (q) => {
      await q.rows(`INSERT INTO "boardPlans" ("userId", "title") VALUES ($1, 'Orphan')`, [
        fixture.owner,
      ]);
      const refused = await q.migrate(MIGRATION, 'up').then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(refused).toContain('1 board plan(s) have no project');
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "boardPlans" WHERE "userId" = $1 AND "projectId" IS NULL`,
          [fixture.owner],
        ),
      ).toBe(1);
    });
  },

  // Bug caught: a plan made or edited with no project, or a project deleted out from under its plans
  // (the old SET NULL), or the plan losing its project through the up.
  afterUp: async (db) => {
    const { owner, project, plan } = fixture;
    expect(
      await db.rows(`SELECT "projectId"::int AS "projectId" FROM "boardPlans" WHERE "id" = $1`, [
        plan,
      ]),
    ).toEqual([{ projectId: project }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`INSERT INTO "boardPlans" ("userId", "title") VALUES ($1, 'No project')`, [
          owner,
        ]),
      ).toContain('null value in column "projectId"');
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "projectId" = NULL WHERE "id" = $1`, [plan]),
      ).toContain('null value in column "projectId"');
      expect(await q.refusal(`DELETE FROM "projects" WHERE "id" = $1`, [project])).toBe(
        'boardPlans_project_fkey',
      );
    });
  },

  // Bug caught: RESTRICT firing inside the user's own cascade (the user's projects deleted before
  // its plans), so a user with a plan could no longer be deleted.
  atLatest: async (db) => {
    await db.probe(async (q) => {
      const user = await newUser(q, 'leaving');
      await q.rows(planIn, [user, await newProject(q, user), 'Gone with the user']);
      expect(await q.refusal(`DELETE FROM "users" WHERE "id" = $1`, [user])).toBeNull();
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "boardPlans" WHERE "userId" = $1`, [user]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that keeps the column NOT NULL, or the key refusing the delete, so the
  // code before 93 (which nulls a deleted project's plans) fails.
  afterDown: async (db) => {
    const { project, plan } = fixture;
    await db.probe(async (q) => {
      expect(await q.refusal(`DELETE FROM "projects" WHERE "id" = $1`, [project])).toBeNull();
      expect(await q.rows(`SELECT "projectId" FROM "boardPlans" WHERE "id" = $1`, [plan])).toEqual([
        { projectId: null },
      ]);
    });
  },
};

export default step;
