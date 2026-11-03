import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 66 (taskChecks, checkRuns, tasks.highRisk), over two users who each have a card, an
 * agent and a session from before it. High tier for the keys that keep a check or a run on its own
 * user's card, agent and session (the worker must never be handed another user's card back), and
 * for the checks that keep a check's kind and its text together and a run's status and finish time
 * together. Adds tables, columns, constraints and indexes only, so it declares nothing.
 */

interface World {
  user: number;
  agent: number;
  session: string;
  task: number;
}

const blank: World = { user: 0, agent: 0, session: '', task: 0 };
const fixture: { owner: World; stranger: World } = { owner: { ...blank }, stranger: { ...blank } };

const newWorld = async (q: Queries, name: string): Promise<World> => {
  const user = await newUser(q, name);
  const accountId = await newAccount(q, user);
  const agent = await newAgent(q, user, 'Worker');
  const session = await newSession(q, { accountId, userId: user });
  const task = await q.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [user]);
  return { user, agent, session, task };
};

const check = async (q: Queries, columns: Record<string, unknown>): Promise<string | null> => {
  const row = {
    userId: fixture.owner.user,
    taskId: fixture.owner.task,
    kind: 'command',
    run: 'true',
    setByKind: 'owner',
    ...columns,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "taskChecks" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const checkRun = async (q: Queries, columns: Record<string, unknown>): Promise<string | null> => {
  const row = { userId: fixture.owner.user, taskId: fixture.owner.task, ...columns };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "checkRuns" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const exists = async (db: Db, table: string): Promise<boolean> =>
  (await db.one(`SELECT to_regclass('"${table}"') IS NOT NULL AS "exists"`))['exists'] === true;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
  },

  // Bug caught: a card from before the migration reading as high-risk, so it waits on the owner for
  // no reason; a check or run on another user's card, agent or session; a check whose kind and text
  // disagree, so the runner runs a human look as a shell command; a running run with a finish time,
  // or results that are not a list; an error run that does not say why; a high-risk reason left on a card that is not high-risk.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "highRisk", "highRiskReason" FROM "tasks" WHERE "id" IN ($1, $2)`, [
        fixture.owner.task,
        fixture.stranger.task,
      ]),
    ).toEqual([
      { highRisk: false, highRiskReason: null },
      { highRisk: false, highRiskReason: null },
    ]);
    await db.probe(async (q) => {
      expect([
        await check(q, {}),
        await check(q, { kind: 'human', run: null, what: 'Looks right on a phone' }),
        await check(q, { setByKind: 'agent', setByAgentId: fixture.owner.agent }),
        await checkRun(q, { sessionId: fixture.owner.session }),
        await checkRun(q, { status: 'pass', finishedAt: new Date(), tree: 'abc' }),
      ]).toEqual([null, null, null, null, null]);
      expect([
        await check(q, { taskId: fixture.stranger.task }),
        await check(q, { setByKind: 'agent', setByAgentId: fixture.stranger.agent }),
        await check(q, { kind: 'human' }),
        await check(q, { what: 'both' }),
        await check(q, { kind: 'shell' }),
        await check(q, { setByAgentId: fixture.owner.agent }),
        await checkRun(q, { taskId: fixture.stranger.task }),
        await checkRun(q, { sessionId: fixture.stranger.session }),
        await checkRun(q, { finishedAt: new Date() }),
        await checkRun(q, { status: 'fail' }),
        await checkRun(q, { status: 'skipped', finishedAt: new Date() }),
        await checkRun(q, { results: '{}' }),
        await checkRun(q, { status: 'error', finishedAt: new Date() }),
        await checkRun(q, { error: 'no workspace' }),
        await q.refusal(`UPDATE "tasks" SET "highRiskReason" = 'R5 item 1' WHERE "id" = $1`, [
          fixture.owner.task,
        ]),
      ]).toEqual([
        'taskChecks_task_fkey',
        'taskChecks_agent_fkey',
        'taskChecks_kind_fields',
        'taskChecks_kind_fields',
        'taskChecks_kind_check',
        'taskChecks_setBy_agent',
        'checkRuns_task_fkey',
        'checkRuns_session_fkey',
        'checkRuns_finished',
        'checkRuns_finished',
        'checkRuns_status_check',
        'checkRuns_results_array',
        'checkRuns_error',
        'checkRuns_error',
        'tasks_highRisk_reason',
      ]);
    });
  },

  // Bug caught: a rollback that leaves a table or a column behind.
  afterDown: async (db) => {
    expect([await exists(db, 'taskChecks'), await exists(db, 'checkRuns')]).toEqual([false, false]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'tasks' AND column_name IN ('highRisk', 'highRiskReason')`,
      ),
    ).toBe(0);
  },
};

export default step;
