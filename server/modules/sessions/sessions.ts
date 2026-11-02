import * as v from 'valibot';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { SessionsQuerySchema } from '../../../shared/validation/Session';
import type { SessionTreeEntry, SessionView, StaleItem } from '../../../shared/validation/Session';
import { getsItem } from '../library/agentLibrary';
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
 * all the sessions of one answer in one query, and whether its prompt is stale, read the same way
 * (STALE_SQL). The tree of a session is everything its agents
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

const notFound = (): LibraryError => new LibraryError('No such session', 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/*
 * What a session's system prompt was built from that has been edited since the session started
 * (shared/validation/Session.ts stale), for many sessions in one query. The prompt holds the agent's
 * definition, its ALWAYS rules and its runbooks' lines (claude/context/composeContext.ts), so those
 * are the candidates; editedAt moves only when that text changes (migration 41), and a session's
 * prompt is fixed at its createdAt. Each candidate rule or runbook comes with the three facts the
 * attach rule reads (by hand, through a role, excluded), so whether the agent gets it is decided by
 * getsItem (library/agentLibrary.ts), the same rule a turn's context is loaded by, not by SQL.
 * Candidates neither attached by hand nor through a role are left out here: getsItem refuses them.
 */
const STALE_SQL = `
WITH "s" AS (
  SELECT "id", "agentId", "userId", "createdAt" FROM "sessions"
  WHERE "id" IN (:ids) AND "agentId" IS NOT NULL
), "items" AS (
  SELECT "s"."id" AS "sessionId", 'agent' AS "kind", 0 AS "rank", "a"."id", "a"."name",
    true AS "byHand", false AS "viaRole", false AS "excluded"
  FROM "s" JOIN "agents" AS "a" ON "a"."id" = "s"."agentId"
  WHERE "a"."editedAt" > "s"."createdAt"
  UNION ALL
  SELECT "s"."id", 'rule', 1, "r"."id", "r"."name", "c"."byHand", "c"."viaRole", "c"."excluded"
  FROM "s" JOIN "rules" AS "r" ON "r"."userId" = "s"."userId"
    AND "r"."editedAt" > "s"."createdAt" AND "r"."trigger"->>'by' = 'ALWAYS'
  CROSS JOIN LATERAL (SELECT
    EXISTS (SELECT 1 FROM "agentRules" AS "h"
      WHERE "h"."agentId" = "s"."agentId" AND "h"."ruleId" = "r"."id") AS "byHand",
    EXISTS (SELECT 1 FROM "agentRoles" AS "ar" JOIN "ruleRoles" AS "ir" ON "ir"."roleId" = "ar"."roleId"
      WHERE "ar"."agentId" = "s"."agentId" AND "ir"."ruleId" = "r"."id") AS "viaRole",
    EXISTS (SELECT 1 FROM "agentRuleExclusions" AS "x"
      WHERE "x"."agentId" = "s"."agentId" AND "x"."ruleId" = "r"."id") AS "excluded") AS "c"
  WHERE "c"."byHand" OR "c"."viaRole"
  UNION ALL
  SELECT "s"."id", 'runbook', 2, "b"."id", "b"."name", "c"."byHand", "c"."viaRole", "c"."excluded"
  FROM "s" JOIN "runbooks" AS "b" ON "b"."userId" = "s"."userId"
    AND "b"."editedAt" > "s"."createdAt"
  CROSS JOIN LATERAL (SELECT
    EXISTS (SELECT 1 FROM "agentRunbooks" AS "h"
      WHERE "h"."agentId" = "s"."agentId" AND "h"."runbookId" = "b"."id") AS "byHand",
    EXISTS (SELECT 1 FROM "agentRoles" AS "ar"
      JOIN "runbookRoles" AS "ir" ON "ir"."roleId" = "ar"."roleId"
      WHERE "ar"."agentId" = "s"."agentId" AND "ir"."runbookId" = "b"."id") AS "viaRole",
    EXISTS (SELECT 1 FROM "agentRunbookExclusions" AS "x"
      WHERE "x"."agentId" = "s"."agentId" AND "x"."runbookId" = "b"."id") AS "excluded") AS "c"
  WHERE "c"."byHand" OR "c"."viaRole"
)
SELECT "sessionId", "kind", "id", "name", "byHand", "viaRole", "excluded" FROM "items"
ORDER BY "sessionId", "rank", "name", "id"`;

interface StaleRow extends StaleItem {
  sessionId: string;
  byHand: boolean;
  viaRole: boolean;
  excluded: boolean;
}

const staleItemsOf = async (sessions: Array<Session>): Promise<Map<string, Array<StaleItem>>> => {
  const stale = new Map<string, Array<StaleItem>>();
  if (sessions.length === 0) return stale;
  const rows = await sequelize.query<StaleRow>(STALE_SQL, {
    replacements: { ids: sessions.map((session) => session.id) },
    type: QueryTypes.SELECT,
  });
  for (const { sessionId, kind, id, name, byHand, viaRole, excluded } of rows) {
    if (!getsItem(byHand, viaRole, excluded)) continue;
    stale.set(sessionId, [...(stale.get(sessionId) ?? []), { kind, id, name }]);
  }
  return stale;
};

const toView = (
  session: Session,
  activity: RunActivity | undefined,
  staleItems: Array<StaleItem>,
): SessionView => ({
  id: session.id,
  title: session.title,
  agentId: session.agentId,
  projectId: session.projectId,
  noProject: session.noProject,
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
  stale: staleItems.length > 0,
  staleItems,
});

const viewsOf = async (sessions: Array<Session>): Promise<Array<SessionView>> => {
  const [activity, stale] = await Promise.all([
    runActivity(sessions.map((session) => session.id)),
    staleItemsOf(sessions),
  ]);
  return sessions.map((session) =>
    toView(session, activity.get(session.id), stale.get(session.id) ?? []),
  );
};

// The row of a session the user owns, or notFound. The id is checked for shape first, because the
// column is a uuid and anything else would reach Postgres as a cast error.
export const ownedSession = async (userId: number, id: string): Promise<Session> => {
  if (!UUID.test(id)) throw notFound();
  const session = await Session.findOne({ where: { id, userId } });
  if (session === null) throw notFound();
  return session;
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
