import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import type { Queries } from '../db';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 99 (noteCleanups), over a user with an agent and a project and a second user with the
 * same. High tier (migration; the index is what keeps a second cleanup of one agent and project
 * from running at once, the keys what keep one user's proposal off another's agent or project).
 * A pure add: no row is lost or rewritten, which the chain's judgement of the up shows with no
 * declaration here.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, project: 0, otherProject: 0 };

const insertCleanup = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    projectId: fixture.project,
    sessionId: randomUUID(),
    status: 'started',
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "noteCleanups" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Coder');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
  },

  // Bug caught (data integrity): two running cleanups for one agent and project, a no-project
  // pair included (NULLs are distinct in a plain unique index); a status outside its set; a
  // proposal naming another user's agent or project; a decided proposal still blocking the next
  // start; a deleted agent's proposals left behind.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insertCleanup(q)).toBeNull();
      expect(await insertCleanup(q)).toBe('noteCleanups_running_key');
      expect(await insertCleanup(q, { status: 'open' })).toBe('noteCleanups_running_key');
      expect(await insertCleanup(q, { status: 'approved' })).toBeNull();
      expect(await insertCleanup(q, { status: 'rejected' })).toBeNull();
      expect(await insertCleanup(q, { projectId: null })).toBeNull();
      expect(await insertCleanup(q, { projectId: null })).toBe('noteCleanups_running_key');
      expect(await insertCleanup(q, { status: 'applied' })).toBe('noteCleanups_status_check');
      expect(await insertCleanup(q, { agentId: fixture.otherAgent })).toBe(
        'noteCleanups_agent_fkey',
      );
      expect(await insertCleanup(q, { projectId: fixture.otherProject })).toBe(
        'noteCleanups_project_fkey',
      );
      expect(await insertCleanup(q, { status: 'open', budgetBefore: -1 })).toBe(
        'noteCleanups_budgetBefore_check',
      );
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "noteCleanups" WHERE "agentId" = $1`, [
          fixture.agent,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'noteCleanups'`,
      ),
    ).toBe(0);
  },
};

export default step;
