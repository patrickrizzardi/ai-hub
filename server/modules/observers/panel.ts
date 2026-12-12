import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { ObserverView, SessionView } from '../../../shared/validation/Session';
import { observedReach } from '../org/reach';
import { liveEndStored } from '../sessions/handedOff';
import { holdOf, pauseOf, runActivity } from '../sessions/runState';
import { treeRootOf } from './tree';

export interface TreeExtras {
  suggestionsReceived: number;
  observers: Array<ObserverView>;
}

type TopFacts = Pick<
  SessionView,
  'id' | 'parentSessionId' | 'handedTo' | 'mode' | 'replacedBySessionId'
>;

const carriesObservers = (session: TopFacts): boolean =>
  (session.parentSessionId === null || session.handedTo !== null) &&
  session.mode !== 'observe' &&
  session.replacedBySessionId === null;

interface ObserverRow {
  id: string;
  rootSessionId: string;
  sessionId: string;
  agentId: number;
  agentName: string;
  suggestions: number;
  earlierSuggestions: number;
}

const observerRowsOf = async (
  userId: number,
  rootSessionIds: Array<string>,
): Promise<Array<ObserverRow>> =>
  sequelize.query<ObserverRow>(
    `SELECT "o"."id", "o"."rootSessionId", "o"."sessionId", "o"."observerAgentId" AS "agentId",
       COALESCE("a"."name", 'an agent') AS "agentName",
       (SELECT count(*)::int FROM "observerSuggestions" AS "x" WHERE "x"."observerId" = "o"."id")
         AS "suggestions",
       (SELECT count(*)::int FROM "observerSuggestions" AS "x"
        WHERE "x"."observerId" = "o"."id" AND "x"."createdAt" < "s"."createdAt")
         AS "earlierSuggestions"
     FROM "observerSessions" AS "o"
     JOIN "sessions" AS "s" ON "s"."id" = "o"."sessionId" AND "s"."userId" = "o"."userId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "o"."observerAgentId" AND "a"."userId" = "o"."userId"
     WHERE "o"."userId" = :userId AND "o"."rootSessionId" IN (:rootSessionIds)
     ORDER BY "a"."name", "o"."id"`,
    { replacements: { userId, rootSessionIds }, type: QueryTypes.SELECT },
  );

const watchesOf = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
): Promise<Map<number, Array<number>>> => {
  const unique = [...new Set(agentIds)];
  const reaches = await Promise.all(unique.map(async (agentId) => observedReach(userId, agentId)));
  return new Map(
    unique.map((agentId, at) => [
      agentId,
      (reaches[at]?.targets ?? []).map((target) => target.agentId),
    ]),
  );
};

const observerViewsOf = async (
  userId: number,
  rows: Array<ObserverRow>,
): Promise<Map<string, Array<ObserverView>>> => {
  if (rows.length === 0) return new Map();
  const sessionIds = rows.map((row) => row.sessionId);
  const [activity, sessions, watches] = await Promise.all([
    runActivity(sessionIds),
    Session.findAll({ where: { userId, id: sessionIds } }),
    watchesOf(
      userId,
      rows.map((row) => row.agentId),
    ),
  ]);
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const byRoot = new Map<string, Array<ObserverView>>();
  for (const row of rows) {
    const session = sessionById.get(row.sessionId);
    const ran = activity.get(row.sessionId);
    if (session === undefined || ran === undefined) continue;
    const view: ObserverView = {
      sessionId: row.sessionId,
      agentId: row.agentId,
      agentName: row.agentName,
      watches: watches.get(row.agentId) ?? [],
      state: ran.state,
      pause: pauseOf(session.paused && !session.retired, ran.state !== 'idle'),
      hold: holdOf(session),
      lastOutcome: ran.lastOutcome,
      lastRunAt: ran.lastRunAt?.toISOString() ?? null,
      suggestions: row.suggestions,
      earlierSuggestions: row.earlierSuggestions,
    };
    byRoot.set(row.rootSessionId, [...(byRoot.get(row.rootSessionId) ?? []), view]);
  }
  return byRoot;
};

const suggestionsReceivedOf = async (sessionIds: Array<string>): Promise<Map<string, number>> => {
  if (sessionIds.length === 0) return new Map();
  const rows = await sequelize.query<{ targetSessionId: string; received: number }>(
    `SELECT "targetSessionId", count(*)::int AS "received" FROM "observerSuggestions"
     WHERE "targetSessionId" IN (:sessionIds) GROUP BY "targetSessionId"`,
    { replacements: { sessionIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.targetSessionId, row.received]));
};

export const treeExtrasOf = async (
  userId: number,
  views: ReadonlyArray<TopFacts>,
): Promise<Map<string, TreeExtras>> => {
  const received = await suggestionsReceivedOf(views.map((view) => view.id));
  const carriers = views.filter(carriesObservers);
  const roots = await Promise.all(
    carriers.map(async (view) => ({ id: view.id, root: await treeRootOf(userId, view.id) })),
  );
  const rootIds = [...new Set(roots.flatMap(({ root }) => root ?? []))];
  const observers =
    rootIds.length === 0
      ? new Map<string, Array<ObserverView>>()
      : await observerViewsOf(userId, await observerRowsOf(userId, rootIds));
  const rootOf = new Map(roots.map(({ id, root }) => [id, root]));
  return new Map(
    views.map((view) => {
      const root = rootOf.get(view.id) ?? null;
      return [
        view.id,
        {
          suggestionsReceived: received.get(view.id) ?? 0,
          observers: root === null ? [] : (observers.get(root) ?? []),
        },
      ];
    }),
  );
};

export const carrierOfRoot = async (rootSessionId: string): Promise<string> =>
  liveEndStored(rootSessionId);

export const rootsOfObserverSessions = async (
  sessionIds: ReadonlyArray<string>,
): Promise<Array<{ userId: number; rootSessionId: string }>> => {
  if (sessionIds.length === 0) return [];
  return sequelize.query<{ userId: number; rootSessionId: string }>(
    `SELECT DISTINCT "userId", "rootSessionId" FROM "observerSessions"
     WHERE "sessionId" IN (:sessionIds)`,
    { replacements: { sessionIds: [...sessionIds] }, type: QueryTypes.SELECT },
  );
};
