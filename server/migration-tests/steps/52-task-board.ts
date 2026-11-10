import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 52 (the task board), over two users who each have an account, an agent and a session.
 * High tier for the keys that keep one user's card off another user's agent, session, plan or
 * dependencies, and for the checks that tie blockedBy, the accepted session and the trigger to the
 * status. Adds tables and columns only, so it declares nothing.
 */

interface World {
  user: number;
  agent: number;
  session: string;
}

const fixture: { owner: World; stranger: World } = {
  owner: { user: 0, agent: 0, session: '' },
  stranger: { user: 0, agent: 0, session: '' },
};

const newWorld = async (q: Queries, name: string): Promise<World> => {
  const user = await newUser(q, name);
  const accountId = await newAccount(q, user);
  const agent = await newAgent(q, user, 'Worker');
  const session = await newSession(q, { accountId, userId: user });
  return { user, agent, session };
};

const insertSql = (table: string, row: Record<string, unknown>): string => {
  const names = Object.keys(row);
  return `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`;
};

const insert = async (
  q: Queries,
  table: string,
  row: Record<string, unknown>,
): Promise<string | null> => q.refusal(insertSql(table, row), Object.values(row));

const insertId = async (q: Queries, table: string, row: Record<string, unknown>): Promise<number> =>
  q.id(insertSql(table, row), Object.values(row));

const task = (columns: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: fixture.owner.user,
  title: 'Card',
  ...columns,
});

const exists = async (q: Queries, table: string): Promise<boolean> =>
  (await q.one(`SELECT to_regclass('"${table}"') IS NOT NULL AS "exists"`))['exists'] === true;

const TABLES = [
  'boardPlans',
  'tasks',
  'taskDependencies',
  'taskTodos',
  'taskEvents',
  'taskWatches',
  'boardGrants',
];

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
  },

  // Bug caught: a card naming another user's agent, session, plan or dependency (a key without
  // userId); a blocked card with no reason, or a reason on a card that is not blocked; an accepted
  // session on a card that is not inProgress; trigger fields with no trigger kind; a card
  // depending on itself; a status or enum outside its list let in.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const { owner, stranger } = fixture;
      const theirPlan = await insertId(q, 'boardPlans', { userId: stranger.user, title: 'P' });
      const theirTask = await insertId(q, 'tasks', task({ userId: stranger.user }));
      const mine = await insertId(q, 'tasks', task());
      const other = await insertId(q, 'tasks', task());
      expect([
        await insert(q, 'tasks', task({ assignedAgentId: owner.agent })),
        await insert(q, 'tasks', task({ status: 'inProgress', acceptedSessionId: owner.session })),
        await insert(
          q,
          'tasks',
          task({ status: 'blocked', blockedBy: 'lead', blockedReason: 'x' }),
        ),
        await insert(q, 'tasks', task({ status: 'parked', triggerKind: 'text', triggerText: 't' })),
        await insert(q, 'taskDependencies', {
          taskId: mine,
          dependsOnId: other,
          userId: owner.user,
        }),
      ]).toEqual([null, null, null, null, null]);
      const refused = [
        await insert(q, 'tasks', task({ assignedAgentId: stranger.agent })),
        await insert(q, 'tasks', task({ planId: theirPlan })),
        await insert(
          q,
          'tasks',
          task({ status: 'inProgress', acceptedSessionId: stranger.session }),
        ),
        await insert(q, 'tasks', task({ triggerKind: 'cardDone', triggerTaskId: theirTask })),
        await insert(q, 'tasks', task({ status: 'nonsense' })),
        await insert(q, 'tasks', task({ status: 'blocked' })),
        await insert(q, 'tasks', task({ status: 'blocked', blockedBy: 'lead' })),
        await insert(q, 'tasks', task({ blockedReason: 'why' })),
        await insert(
          q,
          'tasks',
          task({ status: 'blocked', blockedBy: 'boss', blockedReason: 'x' }),
        ),
        await insert(q, 'tasks', task({ status: 'queued', acceptedSessionId: owner.session })),
        await insert(q, 'tasks', task({ triggerText: 'orphan' })),
        await insert(q, 'tasks', task({ triggerKind: 'text', triggerTaskId: mine })),
        await insert(q, 'tasks', task({ triggerKind: 'time' })),
        await insert(q, 'taskDependencies', {
          taskId: mine,
          dependsOnId: mine,
          userId: owner.user,
        }),
        await insert(q, 'taskDependencies', {
          taskId: mine,
          dependsOnId: theirTask,
          userId: owner.user,
        }),
        await insert(q, 'taskEvents', {
          taskId: mine,
          userId: owner.user,
          toStatus: 'queued',
          actorKind: 'robot',
        }),
        await insert(q, 'taskWatches', {
          userId: owner.user,
          watcherSessionId: stranger.session,
          targetKind: 'task',
          targetId: mine,
        }),
        await insert(q, 'boardGrants', {
          userId: owner.user,
          agentId: stranger.agent,
          status: 'backlog',
        }),
        await insert(q, 'boardGrants', {
          userId: owner.user,
          agentId: owner.agent,
          status: 'nope',
        }),
      ];
      expect(refused).toEqual([
        'tasks_agent_fkey',
        'tasks_plan_fkey',
        'tasks_session_fkey',
        'tasks_trigger_task_fkey',
        'tasks_status_check',
        'tasks_blocked_fields',
        'tasks_blocked_fields',
        'tasks_blocked_fields',
        'tasks_blockedBy_check',
        'tasks_accepted_in_progress',
        'tasks_trigger_fields',
        'tasks_trigger_task',
        'tasks_triggerKind_check',
        'taskDependencies_differ',
        'taskDependencies_dependsOn_fkey',
        'taskEvents_actorKind_check',
        'taskWatches_session_fkey',
        'boardGrants_agent_fkey',
        'boardGrants_status_check',
      ]);
      expect(
        await q.rows(`SELECT "defaultWatch", "boardScope" FROM "agents" WHERE "id" = $1`, [
          owner.agent,
        ]),
      ).toEqual([{ defaultWatch: 'task', boardScope: 'reach' }]);
      expect(
        await q.refusal(`UPDATE "agents" SET "boardScope" = 'everyone' WHERE "id" = $1`, [
          owner.agent,
        ]),
      ).toBe('agents_boardScope_check');
      expect(await q.refusal(`UPDATE "hubSettings" SET "taskDependencyGate" = 'never'`)).toBe(
        'hubSettings_taskDependencyGate_check',
      );
    });
  },

  // Bug caught: deleting a card's agent, session or plan deleting the card (instead of nulling its
  // own column), deleting the card a trigger waits for deleting the parked card, deleting a card
  // leaving its todos, dependencies or history, deleting the user leaving rows.
  atLatest: async (db) => {
    await db.probe(async (q) => {
      const { owner } = fixture;
      const plan = await insertId(q, 'boardPlans', {
        userId: owner.user,
        projectId: await newProject(q, owner.user),
        title: 'P',
      });
      const waited = await insertId(q, 'tasks', task());
      const parked = await insertId(
        q,
        'tasks',
        task({
          status: 'parked',
          triggerKind: 'cardDone',
          triggerTaskId: waited,
          planId: plan,
          assignedAgentId: owner.agent,
        }),
      );
      const working = await insertId(
        q,
        'tasks',
        task({ status: 'inProgress', acceptedSessionId: owner.session }),
      );
      await insert(q, 'taskTodos', { taskId: waited, userId: owner.user, text: 't' });
      await insert(q, 'taskEvents', {
        taskId: waited,
        userId: owner.user,
        toStatus: 'backlog',
        actorKind: 'owner',
      });
      await insert(q, 'taskDependencies', {
        taskId: parked,
        dependsOnId: waited,
        userId: owner.user,
      });
      await q.rows(`DELETE FROM "boardPlans" WHERE "id" = $1`, [plan]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [owner.agent]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [owner.session]);
      expect(
        await q.rows(
          `SELECT "id", "planId", "assignedAgentId", "acceptedSessionId" FROM "tasks"
           WHERE "id" = ANY($1) ORDER BY "id"`,
          [[parked, working]],
        ),
      ).toEqual([
        { id: parked, planId: null, assignedAgentId: null, acceptedSessionId: null },
        { id: working, planId: null, assignedAgentId: null, acceptedSessionId: null },
      ]);
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [waited]);
      expect(
        await q.rows(`SELECT "triggerTaskId", "status" FROM "tasks" WHERE "id" = $1`, [parked]),
      ).toEqual([{ triggerTaskId: null, status: 'parked' }]);
      const left = await q.count(
        `SELECT (SELECT count(*) FROM "taskTodos" WHERE "taskId" = $1)
              + (SELECT count(*) FROM "taskEvents" WHERE "taskId" = $1)
              + (SELECT count(*) FROM "taskDependencies" WHERE "dependsOnId" = $1) AS "n"`,
        [waited],
      );
      expect(left).toBe(0);
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [owner.user]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "tasks" WHERE "userId" = $1`, [owner.user]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a table or column behind, or drops the agents and hub
  // settings row beside them.
  afterDown: async (db) => {
    for (const table of TABLES) expect(await exists(db, table)).toBe(false);
    expect(
      await db.rows(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
         WHERE (table_name = 'agents' AND column_name IN ('defaultWatch', 'boardScope'))
            OR (table_name = 'hubSettings' AND column_name = 'taskDependencyGate')`,
      ),
    ).toEqual([{ n: 0 }]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "agents" WHERE "userId" = ANY($1)`, [
        [fixture.owner.user, fixture.stranger.user],
      ]),
    ).toBe(2);
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "hubSettings"`)).toBe(1);
  },
};

export default step;
