import * as v from 'valibot';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { SessionsQuerySchema } from '../../../shared/validation/Session';
import type { SessionTreeEntry, SessionView } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { onUsageRecorded } from '../claude/usage';
import { isAsking } from './questions';
import { onRunChange } from './runLog';
import { markWaiting, pauseOf, runActivity } from './runState';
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
 * work, a question it asked is opened or answered, it is paused or resumed (pause.ts), a usage row
 * is written for it or for a session below it. publishSessionUpdated sends the owner's open
 * clients the session's fresh tree entry (its view with its costs, the same entry findTree gives
 * it) as a rowUpdated message (library/rowUpdated.ts) at each of those, called after the write it
 * reports has landed.
 */

export const NO_SUCH_SESSION = 'No such session';

const notFound = (): LibraryError => new LibraryError(NO_SUCH_SESSION, 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toView = (session: Session, activity: RunActivity | undefined): SessionView => ({
  id: session.id,
  title: session.title,
  agentId: session.agentId,
  projectId: session.projectId,
  noProject: session.noProject,
  retired: session.retired,
  parentSessionId: session.parentSessionId,
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
  state: activity?.state ?? 'idle',
  // read from the same state as `state`, so the two never disagree within one row
  pause: pauseOf(session.paused, (activity?.state ?? 'idle') !== 'idle'),
  // a parent the owner set by handing the session over, never a dispatcher (handover.ts)
  handedTo: session.handedOver ? session.parentSessionId : null,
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

// The row of a session the user owns, or notFound. The id is checked for shape first, because the
// column is a uuid and anything else would reach Postgres as a cast error.
export const ownedSession = async (userId: number, id: string): Promise<Session> => {
  if (!UUID.test(id)) throw notFound();
  const session = await Session.findOne({ where: { id, userId } });
  if (session === null) throw notFound();
  return session;
};

// The ids among `ids` of sessions the user owns, each once, in the order given, read in one query
// however many there are. An id that is someone else's, does not exist or is not a uuid is left
// out, the same for all three, as ownedSession answers each of them with the same notFound.
export const ownedSessionIds = async (
  userId: number,
  ids: ReadonlyArray<string>,
): Promise<Array<string>> => {
  const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
  if (wanted.length === 0) return [];
  const rows = await Session.findAll({
    attributes: ['id'],
    where: { userId, id: { [Op.in]: wanted } },
  });
  const owned = new Set(rows.map((row) => row.id));
  return wanted.filter((id) => owned.has(id));
};

/*
 * Every session below the session, at any depth, the session itself left out: the ones its agent
 * dispatched or consulted, the ones those dispatched in turn, and so on down the parent links. The
 * walk is UNION, not UNION ALL, so a cycle someone wrote into the table by hand ends it instead of
 * looping, as in TREE_SQL.
 */
export const sessionsBelow = async (userId: number, rootId: string): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "down" AS (
       SELECT "id" FROM "sessions" WHERE "parentSessionId" = :rootId AND "userId" = :userId
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
     )
     SELECT "id" FROM "down" WHERE "id" <> :rootId`,
    { replacements: { rootId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

// Newest activity first; updatedAt is bumped by every finished turn. topLevel=true keeps only the
// sessions no agent dispatched: no parent, or one the owner handed it to (handover.ts); an invalid
// query throws ValiError (400).
export const findAllSessions = async (
  userId: number,
  input: unknown = {},
): Promise<Array<SessionView>> => {
  const { topLevel } = v.parse(SessionsQuerySchema, input);
  return viewsOf(
    await Session.findAll({
      where:
        topLevel === 'true'
          ? { userId, [Op.or]: [{ parentSessionId: null }, { handedOver: true }] }
          : { userId },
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

// What the session and each session below it cost, by id (TREE_SQL).
const treeCosts = async (userId: number, rootId: string): Promise<Map<string, TreeRow>> => {
  const rows = await sequelize.query<TreeRow>(TREE_SQL, {
    replacements: { rootId, userId },
    type: QueryTypes.SELECT,
  });
  return new Map(rows.map((row) => [row.id, row]));
};

// A session's view with its costs: the one mapper of findTree and of the push below, so the row a
// client is pushed is the entry the tree route answers for that session.
const toTreeEntry = (view: SessionView, costs: Map<string, TreeRow>): SessionTreeEntry => ({
  ...view,
  ownCostMicros: costs.get(view.id)?.ownCostMicros ?? 0,
  subtreeCostMicros: costs.get(view.id)?.subtreeCostMicros ?? 0,
});

/*
 * The session and all its descendants as one flat list, the session first and the rest in the
 * order they were created, each with its parentSessionId to rebuild the tree from. With the push
 * below, the only place a dispatched session's spend is added to its dispatcher's.
 */
export const findTree = async (userId: number, id: string): Promise<Array<SessionTreeEntry>> => {
  const root = await ownedSession(userId, id);
  const costs = await treeCosts(userId, root.id);
  const sessions = await Session.findAll({
    where: { userId, id: [...costs.keys()] },
    order: [
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const ordered = [
    ...sessions.filter((session) => session.id === root.id),
    ...sessions.filter((session) => session.id !== root.id),
  ];
  return (await viewsOf(ordered)).map((view) => toTreeEntry(view, costs));
};

/*
 * Sends the owner the session's tree entry as it is now, one rowUpdated of kind session. Read when the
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
      const [costs, views] = await Promise.all([treeCosts(userId, sessionId), viewsOf([session])]);
      for (const view of views) {
        publishRowUpdated(userId, {
          type: 'rowUpdated',
          kind: 'session',
          row: toTreeEntry(view, costs),
        });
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

/*
 * The session and every session above it, up the parent links, each with its owner: the sessions
 * whose costs a usage row of this one moves. UNION, so a loop written by hand ends the walk, as in
 * TREE_SQL; a session from before owners (null userId) has no client to push to.
 */
const ANCESTRY_SQL = `
WITH RECURSIVE "up" AS (
  SELECT "id", "parentSessionId", "userId" FROM "sessions" WHERE "id" = :sessionId
  UNION
  SELECT "s"."id", "s"."parentSessionId", "s"."userId" FROM "sessions" AS "s"
  JOIN "up" ON "s"."id" = "up"."parentSessionId" AND "s"."userId" = "up"."userId"
)
SELECT "id", "userId" FROM "up" WHERE "userId" IS NOT NULL`;

// The session's cost reached the sessions above it anew: its own cost and the subtree cost of every
// session above it moved, so each of those is pushed once (coalesced per session by pushView), and
// nothing else.
const pushCostChange = async (sessionId: string): Promise<void> => {
  const rows = await sequelize.query<{ id: string; userId: number }>(ANCESTRY_SQL, {
    replacements: { sessionId },
    type: QueryTypes.SELECT,
  });
  for (const { id, userId } of rows) publishSessionUpdated(userId, id);
};

// Pushes the session and every session above it (pushCostChange): after a usage row of it, and
// after it is handed over or taken back (handover.ts), which moves its costs to another line.
export const publishSessionAndAbove = (sessionId: string): void => {
  pushCostChange(sessionId).catch((error: unknown) => {
    console.error(`Pushing the costs of session ${sessionId} failed`, error);
  });
};

// Pushes a session's tree entry when a run of it opens or closes, and the entries of it and every
// session above it when a usage row of it is written; the app wires it once at start.
export const watchSessions = (): void => {
  onRunChange(publishSessionUpdated);
  onUsageRecorded(publishSessionAndAbove);
};
