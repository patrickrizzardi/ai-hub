import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import { BoardError } from './errors';
import { assertSees, sightOf } from './visibility';

/*
 * Watches (.claude/plans/board-contract.md, "Watches and the end-of-task gate"): a session watching
 * a card, or a plan and so every card in it, is woken by their changes, and a plan watch also by the
 * owner moving the plan itself into done or cancelled (sessions/boardWake.ts).
 *
 * A session watches only what its agent sees: a card in its sight (visibility.ts), or any plan of
 * its user, since every agent's read_board lists every plan. A plan watch wakes it only for the
 * cards of the plan it sees when the change is made, so a watch never shows a card the agent could
 * not read. Watching twice is one watch.
 *
 * The default watch: the session that dispatched a session (its parent, which a hand-over sets to
 * the receiver) watches each card that session holds, its accepted inProgress card, when it sends
 * it a message through dispatch_agent and when that session accepts a card. The watch is on the
 * card, or on its plan when the dispatcher's agent has defaultWatch plan and the card has one, and
 * nothing is added when the dispatcher already watches the card or its plan, or does not see the
 * card. It applies whether or not the dispatcher holds the watch tools: a dispatcher whose worker
 * holds a card is not sent that worker's settle reports (sessions/reports.ts), and its watch is
 * what tells it how the card goes instead.
 *
 * Rows go with the watcher's session (CASCADE, migration 52).
 */

export type WatchKind = 'task' | 'plan';

export interface WatchTarget {
  kind: WatchKind;
  id: number;
}

const addWatch = async (
  userId: number,
  sessionId: string,
  { kind, id }: WatchTarget,
): Promise<boolean> => {
  const rows = await sequelize.query<{ id: number }>(
    `INSERT INTO "taskWatches" ("userId", "watcherSessionId", "targetKind", "targetId")
     VALUES (:userId, :sessionId, :kind, :id)
     ON CONFLICT ("watcherSessionId", "targetKind", "targetId") DO NOTHING
     RETURNING "id"`,
    { replacements: { userId, sessionId, kind, id }, type: QueryTypes.SELECT },
  );
  return rows.length > 0;
};

// Watches a card or plan as the session inside the caller's transaction, for a card the hub files
// on the session's behalf (board/moves.ts fileForLead); a watch already there stays one watch.
export const watchInWrite = async (
  transaction: Transaction,
  userId: number,
  sessionId: string,
  { kind, id }: WatchTarget,
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "taskWatches" ("userId", "watcherSessionId", "targetKind", "targetId")
     VALUES (:userId, :sessionId, :kind, :id)
     ON CONFLICT ("watcherSessionId", "targetKind", "targetId") DO NOTHING`,
    { replacements: { userId, sessionId, kind, id }, transaction },
  );
};

// Watches the card or plan as the agent's session; false when it already did. A card the agent
// does not see, or a plan that is not its user's, is not found.
export const watchAs = async (
  userId: number,
  agentId: number,
  sessionId: string,
  target: WatchTarget,
): Promise<boolean> => {
  if (target.kind === 'task') await assertSees(userId, agentId, target.id);
  else if ((await BoardPlan.count({ where: { id: target.id, userId } })) === 0) {
    throw new BoardError('Plan not found', 'notFound');
  }
  return addWatch(userId, sessionId, target);
};

// False when the session was not watching it.
export const unwatchAs = async (
  userId: number,
  sessionId: string,
  { kind, id }: WatchTarget,
): Promise<boolean> =>
  (
    await sequelize.query(
      `DELETE FROM "taskWatches"
      WHERE "userId" = :userId AND "watcherSessionId" = :sessionId
        AND "targetKind" = :kind AND "targetId" = :id
      RETURNING "id"`,
      { replacements: { userId, sessionId, kind, id }, type: QueryTypes.SELECT },
    )
  ).length > 0;

// Ends the watches on a card held by sessions of the given agents, inside the caller's transaction,
// except the watch of the session `keep` names (a lead has answered the card it was woken for: the
// watches that wake placed are the lead's, never a third agent's; planning/wake.ts and
// backbrief.ts, which keeps the watch of the session that dispatched the worker).
export const dropWatchesOf = async (
  transaction: Transaction,
  userId: number,
  taskId: number,
  { agentIds, keep = null }: { agentIds: ReadonlyArray<number>; keep?: string | null },
): Promise<void> => {
  if (agentIds.length === 0) return;
  await sequelize.query(
    `DELETE FROM "taskWatches" w USING "sessions" s
      WHERE s."id" = w."watcherSessionId" AND w."userId" = :userId
        AND w."targetKind" = 'task' AND w."targetId" = :taskId AND s."agentId" IN (:agentIds)
        AND w."watcherSessionId" IS DISTINCT FROM :keep`,
    { replacements: { userId, taskId, agentIds: [...agentIds], keep }, transaction },
  );
};

// The cards the session holds: accepted by it and still inProgress (a check keeps acceptedSessionId
// to inProgress), by id.
export const heldCards = async (sessionId: string): Promise<Array<Task>> =>
  Task.findAll({
    where: { acceptedSessionId: sessionId, status: 'inProgress' },
    order: [['id', 'ASC']],
  });

// The default watch of `dispatcherId` on each of the cards (see the header).
export const applyDefaultWatch = async (
  userId: number,
  dispatcherId: string,
  cards: ReadonlyArray<Pick<Task, 'id' | 'planId'>>,
): Promise<void> => {
  if (cards.length === 0) return;
  const dispatcher = await Session.findOne({
    attributes: ['agentId'],
    where: { id: dispatcherId, userId },
  });
  if (dispatcher?.agentId === null || dispatcher?.agentId === undefined) return;
  const [agent, sight] = await Promise.all([
    Agent.findOne({ attributes: ['defaultWatch'], where: { id: dispatcher.agentId, userId } }),
    sightOf(userId, dispatcher.agentId),
  ]);
  for (const card of cards) {
    if (!sight.ids.has(card.id)) continue;
    const plan = card.planId;
    const watched = await sequelize.query(
      `SELECT 1 FROM "taskWatches"
        WHERE "userId" = :userId AND "watcherSessionId" = :dispatcherId
          AND (("targetKind" = 'task' AND "targetId" = :taskId)
            OR ("targetKind" = 'plan' AND "targetId" = :planId))`,
      {
        replacements: { userId, dispatcherId, taskId: card.id, planId: plan ?? -1 },
        type: QueryTypes.SELECT,
      },
    );
    if (watched.length > 0) continue;
    await addWatch(
      userId,
      dispatcherId,
      agent?.defaultWatch === 'plan' && plan !== null
        ? { kind: 'plan', id: plan }
        : { kind: 'task', id: card.id },
    );
  }
};

// A session watching a card, through a watch on the card or on its plan.
export interface Watcher {
  sessionId: string;
  agentId: number;
  via: WatchTarget;
}

// Who watches each card, among the user's live sessions, before visibility (the caller filters by
// what each watcher's agent sees); a session watching a card both ways is listed once, by the card.
export const watchersOf = async (
  userId: number,
  cards: ReadonlyArray<{ taskId: number; planId: number | null }>,
): Promise<Map<number, Array<Watcher>>> => {
  const taskIds = [...new Set(cards.map((card) => card.taskId))];
  const planIds = [
    ...new Set(cards.flatMap((card) => (card.planId === null ? [] : [card.planId]))),
  ];
  const rows = await sequelize.query<{
    sessionId: string;
    agentId: number | null;
    targetKind: WatchKind;
    targetId: number;
  }>(
    `SELECT w."watcherSessionId" AS "sessionId", s."agentId", w."targetKind", w."targetId"
       FROM "taskWatches" w
       JOIN "sessions" s ON s."id" = w."watcherSessionId" AND s."userId" = w."userId"
      WHERE w."userId" = :userId
        AND ((w."targetKind" = 'task' AND w."targetId" IN (:taskIds))
          OR (w."targetKind" = 'plan' AND w."targetId" IN (:planIds)))
      ORDER BY w."targetKind" DESC, w."id"`,
    {
      replacements: {
        userId,
        taskIds,
        // IN () is not valid SQL; no plan id is negative
        planIds: planIds.length === 0 ? [-1] : planIds,
      },
      type: QueryTypes.SELECT,
    },
  );
  const byCard = new Map<number, Array<Watcher>>();
  for (const card of cards) {
    const watchers: Array<Watcher> = [];
    for (const row of rows) {
      if (row.agentId === null || watchers.some((seen) => seen.sessionId === row.sessionId)) {
        continue;
      }
      const watches =
        row.targetKind === 'task' ? row.targetId === card.taskId : row.targetId === card.planId;
      if (watches) {
        watchers.push({
          sessionId: row.sessionId,
          agentId: row.agentId,
          via: { kind: row.targetKind, id: row.targetId },
        });
      }
    }
    byCard.set(card.taskId, watchers);
  }
  return byCard;
};

// The user's agent sessions watching the plan itself (a plan watch), by id.
export const planWatchers = async (userId: number, planId: number): Promise<Array<string>> =>
  (
    await sequelize.query<{ sessionId: string }>(
      `SELECT w."watcherSessionId" AS "sessionId"
         FROM "taskWatches" w
         JOIN "sessions" s ON s."id" = w."watcherSessionId" AND s."userId" = w."userId"
        WHERE w."userId" = :userId AND w."targetKind" = 'plan' AND w."targetId" = :planId
          AND s."agentId" IS NOT NULL
        ORDER BY w."id"`,
      { replacements: { userId, planId }, type: QueryTypes.SELECT },
    )
  ).map((row) => row.sessionId);

// Whether each of the agents sees the card, by agent id; read once per agent per call.
export const sightsOf = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
): Promise<Map<number, ReadonlySet<number>>> => {
  const unique = [...new Set(agentIds)];
  const sights = await Promise.all(unique.map(async (agentId) => sightOf(userId, agentId)));
  return new Map(unique.map((agentId, index) => [agentId, sights[index]?.ids ?? new Set()]));
};
