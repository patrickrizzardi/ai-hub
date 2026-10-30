import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { SessionsQuerySchema } from '../../../shared/validation/Session';
import type { SessionTreeEntry, SessionView } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { isAsking } from './questions';
import { onRunChange } from './runLog';
import { markWaiting, runActivity } from './runState';
import type { RunActivity, WaitReason } from './runState';

/*
 * A user's sessions, read. Every read is scoped to the caller: a session that is someone else's
 * and one that does not exist answer the same 'notFound' with the same message, so a probe learns
 * nothing about which ids exist. Sessions are created only by a dispatch (dispatch.ts), never
 * through REST.
 *
 * Each view carries what the session is doing and how its last run ended (runState.ts), read for
 * all the sessions of one answer in one query. The tree of a session is everything its agents
 * dispatched, and what they dispatched in turn, down the parent links (migration 23), with what
 * each session cost on its own and with everything below it.
 *
 * A view also changes with no request: a run opens or closes, the session waits, its mode turns to
 * work, a question it asked is opened or answered. publishSessionUpdated sends the owner's open
 * clients the fresh view as a rowUpdated message (library/rowUpdated.ts) at each of those, called
 * after the write it reports has landed.
 */

const notFound = (): LibraryError => new LibraryError('No such session', 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toView = (session: Session, activity: RunActivity | undefined): SessionView => ({
  id: session.id,
  title: session.title,
  agentId: session.agentId,
  projectId: session.projectId,
  parentSessionId: session.parentSessionId,
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
  state: activity?.state ?? 'idle',
  lastOutcome: activity?.lastOutcome ?? null,
  lastRunAt: activity?.lastRunAt?.toISOString() ?? null,
  runCount: activity?.runCount ?? 0,
  asking: isAsking(session.id),
  mode: session.mode,
});

const viewsOf = async (sessions: Array<Session>): Promise<Array<SessionView>> => {
  const activity = await runActivity(sessions.map((session) => session.id));
  return sessions.map((session) => toView(session, activity.get(session.id)));
};

/*
 * Sends the owner the session's view as it is now, one rowUpdated of kind session. Read when the
 * push runs, not when it was asked for, and never two reads of one session at once: a change that
 * comes while the view is being read is read once more after, so the last row sent is never older
 * than the last change, however the reads finish. A session deleted since has nothing to send. Never
 * throws and is not awaited: a push that fails is logged, and the client reads over GET on load and
 * on every reconnect (.claude/rules/transport-and-state.md).
 */
const pushing = new Map<string, boolean>();

const pushView = async (userId: number, sessionId: string): Promise<void> => {
  if (pushing.has(sessionId)) {
    pushing.set(sessionId, true);
    return;
  }
  try {
    do {
      pushing.set(sessionId, false);
      const session = await Session.findOne({ where: { id: sessionId, userId } });
      if (session === null) return;
      for (const row of await viewsOf([session])) {
        publishRowUpdated(userId, { type: 'rowUpdated', kind: 'session', row });
      }
    } while (pushing.get(sessionId) === true);
  } finally {
    pushing.delete(sessionId);
  }
};

export const publishSessionUpdated = (userId: number, sessionId: string): void => {
  pushView(userId, sessionId).catch((error: unknown) => {
    console.error(`Pushing session ${sessionId} failed`, error);
  });
};

// markWaiting (runState.ts), with the session's view pushed as the wait starts and as it ends.
export const markSessionWaiting = (
  userId: number,
  sessionId: string,
  reason: WaitReason,
): (() => void) => {
  const resume = markWaiting(sessionId, reason);
  publishSessionUpdated(userId, sessionId);
  return () => {
    resume();
    publishSessionUpdated(userId, sessionId);
  };
};

// Pushes a session's view when a run of it opens or closes; the app wires it once at start.
export const watchSessions = (): void => {
  onRunChange(publishSessionUpdated);
};

// The row of a session the user owns, or notFound. The id is checked for shape first, because the
// column is a uuid and anything else would reach Postgres as a cast error.
export const ownedSession = async (userId: number, id: string): Promise<Session> => {
  if (!UUID.test(id)) throw notFound();
  const session = await Session.findOne({ where: { id, userId } });
  if (session === null) throw notFound();
  return session;
};

// Newest activity first; updatedAt is bumped by every finished turn. topLevel=true keeps only the
// sessions no agent dispatched; an invalid query throws ValiError (400).
export const findAllSessions = async (
  userId: number,
  input: unknown = {},
): Promise<Array<SessionView>> => {
  const { topLevel } = v.parse(SessionsQuerySchema, input);
  return viewsOf(
    await Session.findAll({
      where: topLevel === 'true' ? { userId, parentSessionId: null } : { userId },
      order: [['updatedAt', 'DESC']],
    }),
  );
};

export const findSession = async (userId: number, id: string): Promise<SessionView> => {
  const [view] = await viewsOf([await ownedSession(userId, id)]);
  if (view === undefined) throw notFound();
  return view;
};

// The sessions this one dispatched, oldest first.
export const findChildren = async (userId: number, id: string): Promise<Array<SessionView>> => {
  const session = await ownedSession(userId, id);
  return viewsOf(
    await Session.findAll({
      where: { userId, parentSessionId: session.id },
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
    }),
  );
};

interface TreeRow {
  id: string;
  ownCostMicros: number;
  subtreeCostMicros: number;
}

/*
 * The session and every session below it, with each one's own cost and its subtree's. `down` walks
 * the parent links from the root; `below` pairs each of those sessions with every session under
 * it, itself included, so a subtree's cost is one sum per session. Both are UNION, not UNION ALL,
 * so a cycle someone wrote into the table by hand ends the walk instead of looping, as in hubOps.
 */
const TREE_SQL = `
WITH RECURSIVE "down" AS (
  SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
  UNION
  SELECT "s"."id" FROM "sessions" AS "s"
  JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
), "below" ("ancestor", "id") AS (
  SELECT "id", "id" FROM "down"
  UNION
  SELECT "below"."ancestor", "s"."id" FROM "sessions" AS "s"
  JOIN "below" ON "s"."parentSessionId" = "below"."id" AND "s"."userId" = :userId
), "own" AS (
  SELECT "down"."id", COALESCE(sum("u"."costMicros"), 0)::bigint AS "cost"
  FROM "down" LEFT JOIN "usage" AS "u" ON "u"."sessionId" = "down"."id"
  GROUP BY "down"."id"
)
SELECT "below"."ancestor" AS "id", max("mine"."cost") AS "ownCostMicros",
  sum("own"."cost")::bigint AS "subtreeCostMicros"
FROM "below"
JOIN "own" ON "own"."id" = "below"."id"
JOIN "own" AS "mine" ON "mine"."id" = "below"."ancestor"
GROUP BY "below"."ancestor"`;

/*
 * The session and all its descendants as one flat list, the session first and the rest in the
 * order they were created, each with its parentSessionId to rebuild the tree from. The only place a
 * dispatched session's spend is added to its dispatcher's.
 */
export const findTree = async (userId: number, id: string): Promise<Array<SessionTreeEntry>> => {
  const root = await ownedSession(userId, id);
  const costs = await sequelize.query<TreeRow>(TREE_SQL, {
    replacements: { rootId: root.id, userId },
    type: QueryTypes.SELECT,
  });
  const byId = new Map(costs.map((row) => [row.id, row]));
  const sessions = await Session.findAll({
    where: { userId, id: [...byId.keys()] },
    order: [
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const ordered = [
    ...sessions.filter((session) => session.id === root.id),
    ...sessions.filter((session) => session.id !== root.id),
  ];
  return (await viewsOf(ordered)).map((view) => ({
    ...view,
    ownCostMicros: byId.get(view.id)?.ownCostMicros ?? 0,
    subtreeCostMicros: byId.get(view.id)?.subtreeCostMicros ?? 0,
  }));
};
