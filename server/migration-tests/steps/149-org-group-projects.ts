import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newProject, newSeat, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 149 (orgGroupProjects), over two users' groups and projects. High tier: it is the key
 * that stops a group being linked to another user's project, and the cascade that must drop a
 * link, never a seat, agent or project. It changes no existing row, so it declares nothing.
 */

const MIGRATION = '149-org-group-projects';
const fixture = { owner: 0, stranger: 0, seat: 0, agent: 0, project: 0, theirProject: 0 };

const groupOf = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(`INSERT INTO "orgGroups" ("userId", "name") VALUES ($1, $2)`, [userId, name]);

const link = async (
  q: Queries,
  groupId: number,
  projectId: number,
  userId: number,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "orgGroupProjects" ("groupId", "projectId", "userId") VALUES ($1, $2, $3)`,
    [groupId, projectId, userId],
  );

const linkCount = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "orgGroupProjects"`);

const tableExists = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT to_regclass('"orgGroupProjects"') IS NOT NULL AS "exists"`))['exists'];

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
    [fixture.seat, fixture.agent] = await newSeat(db, fixture.owner, 'Linked');
    fixture.project = await newProject(db, fixture.owner, 'Mine');
    fixture.theirProject = await newProject(db, fixture.stranger, 'Theirs');
  },

  // Bug caught: a link accepted twice, or between a group and another user's project or under
  // another user's id; deleting a group or a project leaving its link behind, or taking a seat, an
  // agent or the other side with it.
  afterUp: async (db) => {
    expect(await tableExists(db)).toBe(true);
    await db.probe(async (q) => {
      const { owner, stranger, project, theirProject, seat, agent } = fixture;
      const group = await groupOf(q, owner, 'Software');
      const strangersGroup = await groupOf(q, stranger, 'Software');
      expect(await link(q, group, project, owner)).toBeNull();
      expect(await link(q, group, project, owner)).toBe('orgGroupProjects_pkey');
      expect(await link(q, group, theirProject, owner)).toBe('orgGroupProjects_project_fkey');
      expect(await link(q, group, theirProject, stranger)).toBe('orgGroupProjects_group_fkey');
      expect(await link(q, strangersGroup, project, stranger)).toBe(
        'orgGroupProjects_project_fkey',
      );
      expect(await link(q, strangersGroup, theirProject, stranger)).toBeNull();

      await q.rows(`DELETE FROM "orgGroups" WHERE "id" = $1`, [group]);
      expect(await linkCount(q)).toBe(1);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "projects" WHERE "id" = $1`, [project]),
      ).toBe(1);

      const second = await groupOf(q, owner, 'Gaming');
      expect(await link(q, second, project, owner)).toBeNull();
      await q.rows(`UPDATE "orgSeats" SET "groupId" = $1 WHERE "id" = $2`, [second, seat]);
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [project]);
      expect(await linkCount(q)).toBe(1);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "orgGroups" WHERE "id" = $1`, [second]),
      ).toBe(1);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "agents" WHERE "id" = $1`, [agent]),
      ).toBe(1);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "orgSeats" WHERE "id" = $1`, [seat]),
      ).toBe(1);
    });
  },

  // Bug caught: a rollback that drops more than the table, or leaves it, or an up after it that
  // does not start with no links.
  afterDown: async (db) => {
    expect(await tableExists(db)).toBe(false);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(await tableExists(q)).toBe(true);
      expect(await linkCount(q)).toBe(0);
    });
  },
};

export default step;
