import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 63 (planSessions and planAnswers), over two users who each have an agent, a session, a
 * plan and a card. High tier for the keys that keep one user's guided session off another user's
 * agent, run, plan or card, and its answers off another user's session, and for the checks that keep
 * an answer's status and times in order. Adds tables, constraints and indexes only, so it declares
 * nothing.
 */

interface World {
  user: number;
  agent: number;
  session: string;
  plan: number;
  task: number;
}

const blank: World = { user: 0, agent: 0, session: '', plan: 0, task: 0 };
const fixture: { owner: World; stranger: World } = { owner: { ...blank }, stranger: { ...blank } };

const newWorld = async (q: Queries, name: string): Promise<World> => {
  const user = await newUser(q, name);
  const agent = await newAgent(q, user, 'Planner');
  const session = await newSession(q, { accountId: await newAccount(q, user), userId: user });
  const plan = await q.id(
    `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, 'Plan')`,
    [user, await newProject(q, user)],
  );
  const task = await q.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [user]);
  return { user, agent, session, plan, task };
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

const planSession = (
  world: World,
  columns: Record<string, unknown> = {},
): Record<string, unknown> => ({
  userId: world.user,
  agentId: world.agent,
  sessionId: world.session,
  planId: world.plan,
  taskId: world.task,
  sequence: 'routing',
  ...columns,
});

const answer = (
  planSessionId: number,
  columns: Record<string, unknown> = {},
): Record<string, unknown> => ({
  planSessionId,
  userId: fixture.owner.user,
  questionKey: 'R1',
  answer: JSON.stringify({ kind: 'build' }),
  status: 'answered',
  ...columns,
});

const exists = async (q: Queries, table: string): Promise<boolean> =>
  (await q.one(`SELECT to_regclass('"${table}"') IS NOT NULL AS "exists"`))['exists'] === true;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
  },

  // Bug caught: a guided session naming another user's agent, run, plan or card; an answer filed
  // under another user's session; an answered row with no answer; a status outside its list; a
  // revision dated before the first answer; one question answered twice in one session.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const { owner, stranger } = fixture;
      const mine = await q.id(
        insertSql('planSessions', planSession(owner)),
        Object.values(planSession(owner)),
      );
      expect(
        await q.rows(`SELECT "status", "version", "routedTo" FROM "planSessions" WHERE "id" = $1`, [
          mine,
        ]),
      ).toEqual([{ status: 'open', version: 1, routedTo: null }]);
      expect([
        await insert(q, 'planAnswers', answer(mine)),
        await insert(
          q,
          'planAnswers',
          answer(mine, { questionKey: 'R2', answer: null, status: 'deferred' }),
        ),
      ]).toEqual([null, null]);
      const refused = [
        await insert(q, 'planSessions', planSession(owner, { agentId: stranger.agent })),
        await insert(q, 'planSessions', planSession(owner, { sessionId: stranger.session })),
        await insert(q, 'planSessions', planSession(owner, { planId: stranger.plan })),
        await insert(q, 'planSessions', planSession(owner, { taskId: stranger.task })),
        await insert(q, 'planSessions', planSession(owner, { status: 'paused' })),
        await insert(q, 'planAnswers', answer(mine, { userId: stranger.user, questionKey: 'R3' })),
        await insert(q, 'planAnswers', answer(mine, { questionKey: 'R3', answer: null })),
        await insert(q, 'planAnswers', answer(mine, { questionKey: 'R3', status: 'skipped' })),
        await insert(
          q,
          'planAnswers',
          answer(mine, {
            questionKey: 'R3',
            answeredAt: '2026-11-03T10:00:00Z',
            revisedAt: '2026-11-03T09:00:00Z',
          }),
        ),
        await insert(q, 'planAnswers', answer(mine)),
      ];
      expect(refused).toEqual([
        'planSessions_agent_fkey',
        'planSessions_session_fkey',
        'planSessions_plan_fkey',
        'planSessions_task_fkey',
        'planSessions_status_check',
        'planAnswers_session_fkey',
        'planAnswers_answered_has_answer',
        'planAnswers_status_check',
        'planAnswers_revised_after',
        'planAnswers_pkey',
      ]);
    });
  },

  // Bug caught: deleting the agent, run, plan or card a guided session names deleting the session
  // (instead of nulling its own column), so the record of how a plan was made goes with it; deleting
  // the user leaving sessions or answers behind.
  atLatest: async (db) => {
    await db.probe(async (q) => {
      const { owner } = fixture;
      const id = await q.id(
        insertSql('planSessions', planSession(owner)),
        Object.values(planSession(owner)),
      );
      await insert(q, 'planAnswers', answer(id));
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [owner.agent]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [owner.session]);
      await q.rows(`DELETE FROM "boardPlans" WHERE "id" = $1`, [owner.plan]);
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [owner.task]);
      expect(
        await q.rows(
          `SELECT "agentId", "sessionId", "planId", "taskId",
                  (SELECT count(*)::int FROM "planAnswers" WHERE "planSessionId" = $1) AS "answers"
           FROM "planSessions" WHERE "id" = $1`,
          [id],
        ),
      ).toEqual([{ agentId: null, sessionId: null, planId: null, taskId: null, answers: 1 }]);
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [owner.user]);
      expect(
        await q.count(
          `SELECT (SELECT count(*) FROM "planSessions" WHERE "userId" = $1)
                + (SELECT count(*) FROM "planAnswers" WHERE "userId" = $1) AS "n"`,
          [owner.user],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a table behind.
  afterDown: async (db) => {
    expect(await exists(db, 'planSessions')).toBe(false);
    expect(await exists(db, 'planAnswers')).toBe(false);
  },
};

export default step;
