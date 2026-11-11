import type { Harness } from './harness';
import type { TaskStatus } from '../../shared/validation/Board';
import type { SequenceName } from '../../shared/planning/sequences';

/*
 * Rows the Usage page's tests seed straight into the scratch database (usage-stats.test.ts,
 * usage-stats-lenses.test.ts): a user with one account, their sessions, usage rows, cards, card
 * moves, verifications, plans, planning sessions and runs. They skip the endpoints' checks, so each
 * call has to describe a row the hub could have written.
 */

export interface World {
  userId: number;
  accountId: number;
}

export const sql = async (
  query: string,
  bind: Array<unknown>,
): Promise<Array<Record<string, unknown>>> => {
  const { sequelize } = await import('../database/models');
  const [rows] = await sequelize.query(query, { bind });
  return rows as Array<Record<string, unknown>>;
};

export const newWorld = async (h: Harness): Promise<World> => {
  const userId = await h.newUser();
  return { userId, accountId: await h.newAccount(userId) };
};

export const newSession = async (
  world: World,
  agentId: number | null,
  fields: { parent?: string; title?: string; createdAt?: Date } = {},
): Promise<string> => {
  const id = crypto.randomUUID();
  await sql(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "parentSessionId", "title",
       "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()), now())`,
    [
      id,
      world.accountId,
      world.userId,
      agentId,
      fields.parent ?? null,
      fields.title ?? null,
      fields.createdAt ?? null,
    ],
  );
  return id;
};

export interface Spend {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  thinking?: number;
  ms?: number;
  cost?: number;
}

// One usage row; with only a number given, its tokens are all input. The row's durationApiMs is
// half its durationMs plus one, so a total that reads the wrong one of the two cannot match.
export const spend = async (
  world: World,
  sessionId: string,
  when: Date,
  figures: Spend | number,
): Promise<void> => {
  const f: Spend = typeof figures === 'number' ? { input: figures } : figures;
  await sql(
    `INSERT INTO "usage" ("accountId", "sessionId", "model", "resultUuid", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "costMicros", "thinkingTokens",
       "webSearchRequests", "durationMs", "durationApiMs", "numTurns", "isError", "createdAt")
     VALUES ($1, $2, 'sonnet', $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, 1, false, $12)`,
    [
      world.accountId,
      sessionId,
      crypto.randomUUID(),
      f.input ?? 0,
      f.output ?? 0,
      f.cacheRead ?? 0,
      f.cacheWrite ?? 0,
      f.cost ?? 0,
      f.thinking ?? 0,
      f.ms ?? 0,
      Math.floor((f.ms ?? 0) / 2) + 1,
      when,
    ],
  );
};

export const weekly = async (world: World, measuredAt: Date, resetsAt: Date): Promise<void> => {
  await sql(
    `INSERT INTO "planLimitReports" ("accountId", "window", "percent", "resetsAt", "measuredAt")
     VALUES ($1, 'sevenDay', 10, $2, $3)`,
    [world.accountId, resetsAt, measuredAt],
  );
};

export const newTask = async (
  world: World,
  title: string,
  fields: { planId?: number; status?: TaskStatus } = {},
): Promise<number> => {
  const [row] = await sql(
    `INSERT INTO "tasks" ("userId", "title", "planId", "status")
     VALUES ($1, $2, $3, $4) RETURNING "id"`,
    [world.userId, title, fields.planId ?? null, fields.status ?? 'backlog'],
  );
  return Number(row?.['id']);
};

// The verification `sessionId` ran of the card: its agent, round, verdict (null while it runs) and
// findings.
export const verify = async (
  world: World,
  task: number,
  sessionId: string,
  {
    agent,
    round,
    verdict,
    findings = [],
  }: {
    agent: number;
    round: number;
    verdict: 'pass' | 'fail' | 'none' | null;
    findings?: Array<string>;
  },
): Promise<void> => {
  await sql(
    `INSERT INTO "taskVerifications" ("userId", "taskId", "round", "agentId", "lens", "sessionId",
       "verdict", "findings")
     VALUES ($1, $2, $3, $4, 'code', $5, $6, $7::text[])`,
    [world.userId, task, round, agent, sessionId, verdict, findings],
  );
};

// A move of the card to `to` at `at`, by the session (an agent's move) or by the owner (null).
export const move = async (
  world: World,
  task: number,
  to: TaskStatus,
  { by, at }: { by: string | null; at: Date },
): Promise<void> => {
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  await TaskEvent.create({
    taskId: task,
    userId: world.userId,
    toStatus: to,
    actorKind: by === null ? 'owner' : 'agent',
    actorSessionId: by,
    at,
  });
};

export const newPlan = async (h: Harness, world: World, title: string): Promise<number> => {
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  const projectId = await h.newProject(world.userId, `${title} project`);
  const plan = await BoardPlan.create({ userId: world.userId, projectId, title });
  return plan.id;
};

// The planning session that wrote the plan, run in `sessionId`.
export const planned = async (
  world: World,
  planId: number,
  sessionId: string,
  sequence: SequenceName,
): Promise<void> => {
  const { default: PlanSession } = await import('../database/models/PlanSession');
  await PlanSession.create({ userId: world.userId, sessionId, planId, sequence });
};

// A run of the session: open with no outcome, or ended with one.
export const runOf = async (
  world: World,
  sessionId: string,
  outcome: 'finished' | 'stopped' | null,
): Promise<void> => {
  const { default: Run } = await import('../database/models/Run');
  await Run.create({
    runId: crypto.randomUUID(),
    sessionId,
    userId: world.userId,
    startedAt: new Date(),
    endedAt: outcome === null ? null : new Date(),
    outcome,
    reply: outcome === null ? null : '',
  });
};

// A session of the agent with one usage row at `when`: `figures` tokens (all input), or the spend.
export const run = async (
  world: World,
  agentId: number | null,
  when: Date,
  figures: Spend | number,
): Promise<string> => {
  const sessionId = await newSession(world, agentId);
  await spend(world, sessionId, when, figures);
  return sessionId;
};
