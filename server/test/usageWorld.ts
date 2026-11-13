import type { Harness } from './harness';
import type { TaskStatus } from '../../shared/validation/Board';
import type { SequenceName } from '../../shared/planning/sequences';

/*
 * Rows the Usage page's tests seed straight into the scratch database (usage-stats.test.ts,
 * usage-stats-lenses.test.ts, usage-tabs.test.ts): a user with one account, their sessions, usage
 * rows, API requests, cards, card moves, verifications, plans, planning sessions and runs. They skip the endpoints' checks, so each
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
  // the result's own figures, repeated on each model row of it
  apiMs?: number;
  ttftMs?: number | null;
  turns?: number;
  terminalReason?: string | null;
  web?: number;
  model?: 'haiku' | 'sonnet' | 'opus' | 'fable';
  // a second model row of the same result shares its uuid
  resultUuid?: string;
}

// One usage row; with only a number given, its tokens are all input. Unless given, the row is
// sonnet's, its durationApiMs is half its durationMs plus one (so a total that reads the wrong one
// of the two cannot match), and it is a result of its own with one turn and no first-token time.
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
       "webSearchRequests", "durationMs", "durationApiMs", "ttftMs", "numTurns", "terminalReason",
       "isError", "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, false, $17)`,
    [
      world.accountId,
      sessionId,
      f.model ?? 'sonnet',
      f.resultUuid ?? crypto.randomUUID(),
      f.input ?? 0,
      f.output ?? 0,
      f.cacheRead ?? 0,
      f.cacheWrite ?? 0,
      f.cost ?? 0,
      f.thinking ?? 0,
      f.web ?? 0,
      f.ms ?? 0,
      f.apiMs ?? Math.floor((f.ms ?? 0) / 2) + 1,
      f.ttftMs ?? null,
      f.turns ?? 1,
      f.terminalReason ?? null,
      when,
    ],
  );
};

export interface HubRun {
  startedAt: Date;
  // null while open
  endedAt?: Date | null;
  outcome?: 'finished' | 'failed' | 'stopped' | 'interrupted' | 'stalled' | null;
  errorKind?: string | null;
  error?: string | null;
}

// A row of runs for the session, ended or open as given; returns its runId.
export const hubRun = async (world: World, sessionId: string, run: HubRun): Promise<string> => {
  const runId = crypto.randomUUID();
  const ended = (run.outcome ?? null) !== null;
  await sql(
    `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
       "errorKind", "error", "reply")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      runId,
      sessionId,
      world.userId,
      run.startedAt,
      ended ? (run.endedAt ?? run.startedAt) : null,
      run.outcome ?? null,
      run.errorKind ?? null,
      run.outcome === 'failed' ? (run.error ?? 'It failed') : null,
      ended ? '' : null,
    ],
  );
  return runId;
};

export interface Request {
  model?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite5m?: number | null;
  cacheWrite1h?: number | null;
  missTokens?: number | null;
  missExpected?: string | null;
  missAlarm?: boolean;
}

let requestIndex = 0;

// One API request of the run, as the request log records it.
export const request = async (
  sessionId: string,
  runId: string,
  when: Date,
  r: Request = {},
): Promise<void> => {
  requestIndex += 1;
  await sql(
    `INSERT INTO "sessionRequests" ("sessionId", "runId", "requestIndex", "model", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheCreation5mTokens",
       "cacheCreation1hTokens", "missTokens", "missExpected", "missAlarm", "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      sessionId,
      runId,
      requestIndex,
      r.model ?? 'claude-sonnet-4-6',
      r.input ?? 0,
      r.output ?? 0,
      r.cacheRead ?? 0,
      r.cacheWrite ?? 0,
      r.cacheWrite5m ?? null,
      r.cacheWrite1h ?? null,
      r.missTokens ?? null,
      r.missExpected ?? null,
      r.missAlarm ?? false,
      when,
    ],
  );
};

export interface Call {
  // Bash unless given; the label is the name unless given
  name?: string;
  label?: string;
  at: Date;
  ms: number;
  isError?: boolean;
}

// One captured tool call of the session in the run (null for none), classified as the capture
// classifies it.
export const toolCall = async (
  sessionId: string,
  runId: string | null,
  call: Call,
): Promise<void> => {
  const { bashColumns } = await import('../modules/usageStats/toolClass');
  const name = call.name ?? 'Bash';
  const label = call.label ?? name;
  const { bashGroup, testKey } = bashColumns(name, label);
  await sql(
    `INSERT INTO "toolCalls" ("sessionId", "runId", "toolUseId", "name", "label", "startedAt",
       "durationMs", "isError", "bashGroup", "testKey")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      sessionId,
      runId,
      crypto.randomUUID(),
      name,
      label,
      call.at,
      call.ms,
      call.isError ?? false,
      bashGroup,
      testKey,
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

// A card as it stands now: its status (a blocked one with blockedBy, lead unless given, and a
// reason), when
// it was created, its last status change, and its failed verification rounds.
export const newTask = async (
  world: World,
  title: string,
  fields: {
    planId?: number;
    status?: TaskStatus;
    blockedBy?: 'lead' | 'patrick';
    createdAt?: Date;
    changedAt?: Date;
    failed?: number;
  } = {},
): Promise<number> => {
  const status = fields.status ?? 'backlog';
  const [row] = await sql(
    `INSERT INTO "tasks" ("userId", "title", "planId", "status", "blockedBy", "blockedReason",
       "failedVerifications", "createdAt", "statusChangedAt")
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NOT NULL THEN 'Blocked' END, $6,
             coalesce($7::timestamptz, now()), coalesce($8::timestamptz, $7::timestamptz, now()))
     RETURNING "id"`,
    [
      world.userId,
      title,
      fields.planId ?? null,
      status,
      status === 'blocked' ? (fields.blockedBy ?? 'lead') : null,
      fields.failed ?? 0,
      fields.createdAt ?? null,
      fields.changedAt ?? null,
    ],
  );
  return Number(row?.['id']);
};

// The verification `sessionId` ran of the card: its agent, lens (code unless given), round, verdict
// (null while it runs) and findings, started at `at` (now unless given) and decided at `decidedAt`
// (at `at` unless given; never while it runs).
export const verify = async (
  world: World,
  task: number,
  sessionId: string,
  {
    agent,
    round,
    verdict,
    findings = [],
    lens = 'code',
    at,
    decidedAt,
  }: {
    agent: number;
    round: number;
    verdict: 'pass' | 'fail' | 'none' | null;
    findings?: Array<string>;
    lens?: string;
    at?: Date;
    decidedAt?: Date;
  },
): Promise<void> => {
  const started = at ?? new Date();
  await sql(
    `INSERT INTO "taskVerifications" ("userId", "taskId", "round", "agentId", "lens", "sessionId",
       "verdict", "findings", "createdAt", "decidedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10)`,
    [
      world.userId,
      task,
      round,
      agent,
      lens,
      sessionId,
      verdict,
      findings,
      started,
      verdict === null ? null : (decidedAt ?? started),
    ],
  );
};

// A move of the card to `to` at `at`, by the session (an agent's move, carrying the session's agent
// as the hub's does), the owner (null) or the hub ('hub'), from the status it left (`from`, none
// unless given) with the history line's note.
export const move = async (
  world: World,
  task: number,
  to: TaskStatus,
  {
    by,
    at,
    from = null,
    note = null,
  }: { by: string | null; at: Date; from?: TaskStatus | null; note?: string | null },
): Promise<void> => {
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  let actorKind: 'owner' | 'agent' | 'hub' = 'agent';
  if (by === null) actorKind = 'owner';
  else if (by === 'hub') actorKind = 'hub';
  const [session] =
    actorKind === 'agent'
      ? await sql(`SELECT "agentId" FROM "sessions" WHERE "id" = $1`, [by])
      : [];
  const agentId = session?.['agentId'];
  await TaskEvent.create({
    taskId: task,
    userId: world.userId,
    fromStatus: from,
    toStatus: to,
    actorKind,
    actorAgentId: agentId === null || agentId === undefined ? null : Number(agentId),
    actorSessionId: actorKind === 'agent' ? by : null,
    note,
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

/*
 * Another user with a full board and usage around `at`, for the cross-user tests: agents, a chat and
 * a worker session, runs (finished, failed and open), API requests with an unexpected miss, usage
 * rows, cards taken into inProgress, sent to review, verified with findings and blocked on the owner
 * and the lead with reasons. Every title, name, reason and finding holds STRANGER, so a tab that
 * reads any of it shows a figure that is not the caller's or that word.
 */
export const STRANGER = 'stranger';

export const seedStranger = async (h: Harness, at: Date): Promise<World> => {
  const world = await newWorld(h);
  const coder = await h.newAgent(world.userId, { name: `${STRANGER} coder` });
  const checker = await h.newAgent(world.userId, { name: `${STRANGER} checker` });
  const chat = await newSession(world, coder, { title: `${STRANGER} chat` });
  const worker = await newSession(world, coder, { parent: chat, title: `${STRANGER} worker` });
  const minutes = (n: number): Date => new Date(at.getTime() + n * 60_000);
  const ran = await hubRun(world, worker, {
    startedAt: at,
    endedAt: minutes(30),
    outcome: 'finished',
  });
  await hubRun(world, chat, {
    startedAt: minutes(1),
    endedAt: minutes(2),
    outcome: 'failed',
    errorKind: 'overloaded',
    error: STRANGER,
  });
  await hubRun(world, chat, { startedAt: minutes(40) });
  await request(worker, ran, minutes(5), {
    input: 5000,
    cacheWrite: 7000,
    cacheWrite5m: 7000,
    missTokens: 7000,
    missAlarm: true,
  });
  await spend(world, worker, minutes(10), {
    input: 5000,
    output: 900,
    cacheRead: 30_000,
    cacheWrite: 7000,
    thinking: 300,
    ms: 60_000,
    cost: 4000,
    ttftMs: 900,
    web: 2,
  });
  await spend(world, chat, minutes(2), { input: 800, ms: 1000, model: 'opus' });
  const card = async (title: string): Promise<number> => {
    const task = await newTask(world, `${STRANGER} ${title}`, {
      status: 'blocked',
      blockedBy: 'patrick',
      createdAt: minutes(-60),
      failed: 1,
    });
    await move(world, task, 'queued', { by: null, at: minutes(-60) });
    await move(world, task, 'inProgress', { by: worker, at: minutes(1), from: 'queued' });
    await move(world, task, 'needsReview', { by: worker, at: minutes(20), from: 'inProgress' });
    const review = await newSession(world, checker, { title: `${STRANGER} review` });
    await spend(world, review, minutes(25), 600);
    await verify(world, task, review, {
      agent: checker,
      round: 1,
      verdict: 'fail',
      findings: [`${STRANGER} finding`, `${STRANGER} finding`],
      at: minutes(21),
      decidedAt: minutes(25),
    });
    await move(world, task, 'blocked', {
      by: 'hub',
      at: minutes(26),
      from: 'needsReview',
      note: `${STRANGER} reason`,
    });
    return task;
  };
  await card('card one');
  await card('card two');
  const lead = await newTask(world, `${STRANGER} lead block`, {
    status: 'done',
    createdAt: minutes(-30),
  });
  await move(world, lead, 'inProgress', { by: worker, at: minutes(-30) });
  await move(world, lead, 'blocked', {
    by: worker,
    at: minutes(-20),
    from: 'inProgress',
    note: `${STRANGER} lead reason`,
  });
  await move(world, lead, 'done', { by: null, at: minutes(-10), from: 'blocked' });
  return world;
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
