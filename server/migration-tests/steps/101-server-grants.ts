import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 101 (serverGrants), over a user with an agent, a card and a plan, and a second user with
 * the same. High tier (migration; the keys and checks are what keep one user's grant from reaching
 * another's agent, card or plan, and a grant that could never end from being stored). A pure add:
 * no row is lost or rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  otherAgent: 0,
  task: 0,
  otherTask: 0,
  plan: 0,
  otherPlan: 0,
};

const insertGrant = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    serverId: 1,
    until: 'standing',
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "serverGrants" (${names.map((name) => `"${name}"`).join(', ')})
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
    const task = `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`;
    fixture.task = await db.id(task, [fixture.user]);
    fixture.otherTask = await db.id(task, [fixture.other]);
    const plan = `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, 'Plan')`;
    fixture.plan = await db.id(plan, [fixture.user, await newProject(db, fixture.user)]);
    fixture.otherPlan = await db.id(plan, [fixture.other, await newProject(db, fixture.other)]);
  },

  // Bug caught (data integrity): a grant naming another user's agent, card or plan; a level or
  // kind outside its set; a kind missing the column that ends it (an hours grant with no date, a
  // card grant with no card) or carrying one it does not use; a second live grant for one agent and
  // server; a revoked one blocking a new grant; a card or plan reopened after done or cancelled
  // reviving its grant; an agent's, card's or plan's delete leaving grants.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insertGrant(q)).toBeNull();
      expect(await insertGrant(q)).toBe('serverGrants_live_key');
      expect(await insertGrant(q, { serverId: 2, level: 'admin' })).toBeNull();
      expect(await insertGrant(q, { serverId: 3, level: 'root' })).toBe('serverGrants_level_check');
      expect(await insertGrant(q, { serverId: 3, until: 'forever' })).toBe(
        'serverGrants_until_check',
      );
      expect(await insertGrant(q, { agentId: fixture.otherAgent, serverId: 3 })).toBe(
        'serverGrants_agent_fkey',
      );
      expect(await insertGrant(q, { serverId: 3, until: 'card', taskId: fixture.otherTask })).toBe(
        'serverGrants_task_fkey',
      );
      expect(await insertGrant(q, { serverId: 3, until: 'plan', planId: fixture.otherPlan })).toBe(
        'serverGrants_plan_fkey',
      );
      const columns = 'serverGrants_until_columns_check';
      expect(await insertGrant(q, { serverId: 3, until: 'hours' })).toBe(columns);
      expect(await insertGrant(q, { serverId: 3, until: 'card' })).toBe(columns);
      expect(await insertGrant(q, { serverId: 3, until: 'plan' })).toBe(columns);
      expect(
        await insertGrant(q, { serverId: 3, until: 'standing', expiresAt: '2030-01-01' }),
      ).toBe(columns);
      expect(
        await insertGrant(q, {
          serverId: 3,
          until: 'card',
          taskId: fixture.task,
          planId: fixture.plan,
        }),
      ).toBe(columns);
      expect(
        await insertGrant(q, { serverId: 3, until: 'hours', expiresAt: '2030-01-01' }),
      ).toBeNull();
      expect(await insertGrant(q, { serverId: 4, until: 'card', taskId: fixture.task })).toBeNull();
      expect(await insertGrant(q, { serverId: 5, until: 'plan', planId: fixture.plan })).toBeNull();

      // a revoked grant no longer holds the agent and server
      await q.rows(
        `UPDATE "serverGrants" SET "revokedAt" = now() WHERE "agentId" = $1 AND "serverId" = 1`,
        [fixture.agent],
      );
      expect(await insertGrant(q)).toBeNull();

      // a card's or plan's move into done or cancelled ends its grants, and moving it back keeps
      // the end (an agent cannot revive access by reopening); a standing grant is untouched, and
      // the end is refused on a grant tied to nothing
      const ended = `SELECT count(*)::int AS "n" FROM "serverGrants"
        WHERE "agentId" = $1 AND "endedAt" IS NOT NULL`;
      await q.rows(`UPDATE "tasks" SET "status" = 'done' WHERE "id" = $1`, [fixture.task]);
      await q.rows(`UPDATE "tasks" SET "status" = 'inProgress' WHERE "id" = $1`, [fixture.task]);
      await q.rows(`UPDATE "boardPlans" SET "status" = 'cancelled' WHERE "id" = $1`, [
        fixture.plan,
      ]);
      await q.rows(`UPDATE "boardPlans" SET "status" = 'queued' WHERE "id" = $1`, [fixture.plan]);
      expect(
        await q.count(`${ended} AND "until" = 'card' AND "endedStatus" = 'done'`, [fixture.agent]),
      ).toBe(1);
      expect(
        await q.count(`${ended} AND "until" = 'plan' AND "endedStatus" = 'cancelled'`, [
          fixture.agent,
        ]),
      ).toBe(1);
      expect(await q.count(ended, [fixture.agent])).toBe(2);
      expect(
        await insertGrant(q, {
          serverId: 6,
          endedAt: '2030-01-01',
          endedStatus: 'done',
        }),
      ).toBe('serverGrants_ended_check');

      // a card's and a plan's delete take their grants, then the agent's takes the rest
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [fixture.task]);
      await q.rows(`DELETE FROM "boardPlans" WHERE "id" = $1`, [fixture.plan]);
      const left = `SELECT count(*)::int AS "n" FROM "serverGrants" WHERE "agentId" = $1`;
      expect(await q.count(`${left} AND "until" IN ('card', 'plan')`, [fixture.agent])).toBe(0);
      expect(await q.count(left, [fixture.agent])).toBeGreaterThan(0);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(await q.count(left, [fixture.agent])).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table, or the trigger functions on cards and plans, behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'serverGrants'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_proc" WHERE "proname" LIKE 'end_server_grants_of_%'`,
      ),
    ).toBe(0);
  },
};

export default step;
