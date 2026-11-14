import { expect } from 'bun:test';
import { newAgent, newProject, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 109 (sshAccess.until, taskId, planId and the two triggers that end a grant with its card
 * or plan), over a user with grants and requests from before it. High tier (migration; it decides
 * when an agent's access to the user's servers ends): old rows must keep their meaning, a grant must
 * name exactly what its `until` says and only the user's own card or plan, and the access must end
 * in the same transaction as the card or plan, for good.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  project: 0,
  hoursGrantId: 0,
  noLimitGrantId: 0,
  hoursRequestId: 0,
  noLimitRequestId: 0,
  ruleId: 0,
  taskId: 0,
  otherTaskId: 0,
  planId: 0,
};

// what a stored request holds, as the object the database answers with
const storedRequest = (hours: number | null, until: unknown): unknown =>
  JSON.parse(requestOf(hours, until)) as unknown;

const requestOf = (hours: number | null, until: unknown): string =>
  JSON.stringify({
    name: 'SSH access',
    agentId: 0,
    agentName: 'a',
    hours,
    level: 'admin',
    ...(until === undefined ? {} : { until }),
    atRequest: {
      effective: { kind: null, expiresAt: null },
      base: { kind: null, expiresAt: null },
    },
    chatUntil: null,
  });

// Ends the agent's other rows first, so the one-live-row index never decides the outcome.
const endAll = async (queries: Queries): Promise<void> => {
  await queries.rows(`UPDATE "sshAccess" SET "revokedAt" = now() WHERE "agentId" = $1`, [
    fixture.agent,
  ]);
};

const grant = async (queries: Queries, fields: Record<string, unknown>): Promise<string | null> => {
  await endAll(queries);
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    kind: 'layer',
    level: 'observe',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "sshAccess" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const insertRequest = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  proposed: string,
): Promise<number> =>
  db.id(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
     VALUES ($1, $2, 'sshAccess', 'create', $3, 'to read the logs')`,
    [fixture.user, fixture.agent, proposed],
  );

const step: Step = {
  declares: {
    columns: {
      'libraryChanges.proposed':
        'a stored SSH access request gains until, from the hours it asked for',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'until-owner');
    fixture.other = await newUser(db, 'until-stranger');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.hoursGrantId = await db.id(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "expiresAt")
       VALUES ($1, $2, 'base', 'admin', now() + interval '5 hours')`,
      [fixture.user, fixture.agent],
    );
    fixture.noLimitGrantId = await db.id(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level") VALUES ($1, $2, 'layer', 'admin')`,
      [fixture.user, fixture.agent],
    );
    fixture.hoursRequestId = await insertRequest(db, requestOf(4, undefined));
    fixture.noLimitRequestId = await insertRequest(db, requestOf(null, undefined));
    fixture.ruleId = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'rule', 'create', '{"name":"Style"}', 'why')`,
      [fixture.user, fixture.agent],
    );
  },

  // Bug caught: a grant with a time that becomes `none` (a limit dropped) or one with no time that
  // becomes `hours`; a stored request that does not gain the same meaning in `until`, or loses its
  // other fields, or a request of another kind that is touched; a row that names a card and a plan,
  // a card with an `until` of hours, a card or plan of another user (the key must refuse it), an
  // `until` outside the vocabulary; a card finished without ending the grant of it (the trigger),
  // an unrelated card or an unchanged status that ends someone's access, a plan that does not end
  // its grant; reopening that brings the access back.
  afterUp: async (db) => {
    const untilOf = async (id: number): Promise<unknown> =>
      db.one(`SELECT "until", "taskId", "planId" FROM "sshAccess" WHERE "id" = $1`, [id]);
    expect(await untilOf(fixture.hoursGrantId)).toEqual({
      until: 'hours',
      taskId: null,
      planId: null,
    });
    expect(await untilOf(fixture.noLimitGrantId)).toEqual({
      until: 'none',
      taskId: null,
      planId: null,
    });
    const proposedOf = async (id: number): Promise<unknown> =>
      db.one(`SELECT "proposed" FROM "libraryChanges" WHERE "id" = $1`, [id]);
    expect(await proposedOf(fixture.hoursRequestId)).toEqual({
      proposed: storedRequest(4, { kind: 'hours', hours: 4 }),
    });
    expect(await proposedOf(fixture.noLimitRequestId)).toEqual({
      proposed: storedRequest(null, { kind: 'none' }),
    });
    expect(await proposedOf(fixture.ruleId)).toEqual({ proposed: { name: 'Style' } });

    fixture.project = await newProject(db, fixture.user, 'until-project');
    fixture.planId = await db.id(
      `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, 'plan')`,
      [fixture.user, fixture.project],
    );
    fixture.taskId = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'card')`, [
      fixture.user,
    ]);
    fixture.otherTaskId = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'unrelated card')`,
      [fixture.user],
    );
    const otherUsersTask = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'strangers card')`,
      [fixture.other],
    );

    await db.probe(async (queries) => {
      expect(await grant(queries, { until: 'task', taskId: fixture.taskId })).toBeNull();
      expect(await grant(queries, { until: 'plan', planId: fixture.planId })).toBeNull();
      expect(await grant(queries, { until: 'none' })).toBeNull();
      expect(
        await grant(queries, {
          until: 'hours',
          hours: 1,
          expiresAt: new Date(Date.now() + 3_600_000),
        }),
      ).toBeNull();
      // each shape refused
      expect(await grant(queries, { until: 'task' })).toBe('sshAccess_until_check');
      expect(await grant(queries, { until: 'none', taskId: fixture.taskId })).toBe(
        'sshAccess_until_check',
      );
      expect(
        await grant(queries, { until: 'task', taskId: fixture.taskId, planId: fixture.planId }),
      ).toBe('sshAccess_until_check');
      expect(await grant(queries, { until: 'hours' })).toBe('sshAccess_until_check');
      expect(
        await grant(queries, {
          until: 'task',
          taskId: fixture.taskId,
          expiresAt: new Date(Date.now() + 3_600_000),
        }),
      ).toBe('sshAccess_until_check');
      expect(await grant(queries, { until: 'forever' })).toBe('sshAccess_until_check');
      expect(await grant(queries, { until: 'task', taskId: otherUsersTask })).toBe(
        'sshAccess_task_fkey',
      );
      expect(await grant(queries, { until: 'plan', planId: 999_999_999 })).toBe(
        'sshAccess_plan_fkey',
      );
      await endAll(queries);
      expect(
        await queries.refusal(
          `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level") VALUES ($1, $2, 'base', 'admin')`,
          [fixture.user, fixture.agent],
        ),
      ).toContain('null value in column "until"');
    });

    // The access of a card or plan ends in the move itself, for good.
    await endAll(db);
    const liveCount = async (): Promise<number> =>
      db.count(
        `SELECT count(*)::int AS "n" FROM "sshAccess" WHERE "agentId" = $1 AND "revokedAt" IS NULL`,
        [fixture.agent],
      );
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "taskId")
       VALUES ($1, $2, 'base', 'admin', 'task', $3)`,
      [fixture.user, fixture.agent, fixture.taskId],
    );
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "planId")
       VALUES ($1, $2, 'layer', 'admin', 'plan', $3)`,
      [fixture.user, fixture.agent, fixture.planId],
    );
    expect(await liveCount()).toBe(2);
    await db.rows(`UPDATE "tasks" SET "status" = 'inProgress' WHERE "id" = $1`, [fixture.taskId]);
    await db.rows(`UPDATE "tasks" SET "status" = 'done' WHERE "id" = $1`, [fixture.otherTaskId]);
    await db.rows(`UPDATE "tasks" SET "title" = 'card, renamed' WHERE "id" = $1`, [fixture.taskId]);
    expect(await liveCount()).toBe(2);
    await db.rows(`UPDATE "tasks" SET "status" = 'cancelled' WHERE "id" = $1`, [fixture.taskId]);
    expect(await liveCount()).toBe(1);
    await db.rows(`UPDATE "tasks" SET "status" = 'inProgress' WHERE "id" = $1`, [fixture.taskId]);
    expect(await liveCount()).toBe(1);
    await db.rows(`UPDATE "boardPlans" SET "status" = 'queued' WHERE "id" = $1`, [fixture.planId]);
    expect(await liveCount()).toBe(1);
    await db.rows(`UPDATE "boardPlans" SET "status" = 'done' WHERE "id" = $1`, [fixture.planId]);
    expect(await liveCount()).toBe(0);
    await db.rows(`UPDATE "boardPlans" SET "status" = 'backlog' WHERE "id" = $1`, [fixture.planId]);
    expect(await liveCount()).toBe(0);
  },

  // a live grant of a card, and a waiting request for a plan, are there when the down runs
  beforeDown: async (db) => {
    await endAll(db);
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "taskId")
       VALUES ($1, $2, 'base', 'admin', 'task', $3)`,
      [fixture.user, fixture.agent, fixture.taskId],
    );
    fixture.hoursRequestId = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'sshAccess', 'create', $3, 'for the plan')`,
      [fixture.user, fixture.agent, requestOf(null, { kind: 'plan', planId: fixture.planId })],
    );
  },

  // Bug caught: a rollback that leaves a live grant of a card as a grant with no limit (more than it
  // gave); a waiting request for a plan left to be approved as no limit; a request that keeps
  // `until`; a trigger, function or column left behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "sshAccess" WHERE "agentId" = $1 AND "revokedAt" IS NULL`,
        [fixture.agent],
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "status" FROM "libraryChanges" WHERE "id" = $1`, [
        fixture.hoursRequestId,
      ]),
    ).toEqual({ status: 'withdrawn' });
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges"
          WHERE "kind" = 'sshAccess' AND "proposed" ? 'until'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sshAccess' AND "column_name" IN ('until', 'taskId', 'planId')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_trigger" WHERE "tgname" LIKE '%_end_ssh_access'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_proc" WHERE "proname" LIKE 'sshAccess_end_with_%'`,
      ),
    ).toBe(0);
  },
};

export default step;
