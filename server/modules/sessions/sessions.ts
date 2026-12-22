import * as v from 'valibot';
import { Op, QueryTypes, literal } from 'sequelize';
import type { FindAttributeOptions, WhereOptions } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import {
  SESSIONS_SINCE_MINUTES_DEFAULT,
  SessionsQuerySchema,
} from '../../../shared/validation/Session';
import type {
  SessionTreeEntry,
  SessionView,
  SessionsQuery,
} from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { carrierOfRoot, rootsOfObserverSessions, treeExtrasOf } from '../observers/panel';
import type { TreeExtras } from '../observers/panel';
import { hasListener, publishRowUpdated } from '../library/rowUpdated';
import { onUsageRecorded } from '../claude/usage';
import { effectiveAccounts } from './account';
import type { EffectiveAccount } from './account';
import { isAsking } from './questions';
import { idsWithAncestors, projectLeadIds, runningWindowIds } from './sessionWindows';
import { onRunChange } from './runLog';
import { holdOf, markWaiting, pauseOf, runActivity } from './runState';
import { currentToolCall, onToolCallsChange } from './toolCalls';
import { isPaused, runningSessionIds, runningStarter } from './turns';
import type { RunActivity, WaitReason } from './runState';

/*
 * A user's sessions, read. Every read is scoped to the caller: a session that is someone else's
 * and one that does not exist answer the same 'notFound' with the same message, so a probe learns
 * nothing about which ids exist. Sessions are created only by a dispatch (dispatch.ts), never
 * through REST.
 *
 * Each view carries what the session is doing and how its last run ended (runState.ts), and the
 * Claude account its next turn runs on with why (account.ts), each read for all the sessions of one
 * answer in one query. The tree of a session is everything its agents
 * dispatched, and what they dispatched in turn, down the parent links (migration 23), with what
 * each session cost on its own and with everything below it.
 *
 * A view also changes with no request: a run opens or closes, the session waits, its mode turns to
 * work, a question it asked is opened or answered, it is paused or resumed (pause.ts), a usage row
 * is written for it or for a session below it, an account change moves the account it would run on
 * (sessionAccount.ts). publishSessionUpdated sends the owner's open
 * clients the session's fresh tree entry (its view with its costs, the same entry findTree gives
 * it) as a rowUpdated message (library/rowUpdated.ts) at each of those, called after the write it
 * reports has landed.
 */

export const NO_SUCH_SESSION = 'No such session';

const notFound = (): LibraryError => new LibraryError(NO_SUCH_SESSION, 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A session with no runs read: idle, never run.
const NO_ACTIVITY: RunActivity = {
  state: 'idle',
  lastOutcome: null,
  lastRunAt: null,
  runCount: 0,
  askingOwner: false,
};

const HUB_TOOL_PREFIX = 'mcp__hub__';

// The tool call a pausing session waits on, named as the header shows it (SessionView.openToolName).
const waitingToolOf = (session: Session, activity: RunActivity): string | null => {
  if (pauseOf(session.paused && !session.retired, activity.state !== 'idle') !== 'pausing') {
    return null;
  }
  const name = currentToolCall(session.id)?.name;
  if (name === undefined) return null;
  return name.startsWith(HUB_TOOL_PREFIX) ? name.slice(HUB_TOOL_PREFIX.length) : name;
};

const RUNNING_BELOW_SQL = `
WITH RECURSIVE "up" ("runner", "id", "parentSessionId") AS (
  SELECT "id", "id", "parentSessionId" FROM "sessions" WHERE "userId" = $1 AND "id" = ANY($2::uuid[])
  UNION
  SELECT "up"."runner", "s"."id", "s"."parentSessionId" FROM "sessions" AS "s"
  JOIN "up" ON "s"."id" = "up"."parentSessionId" AND "s"."userId" = $1
)
SELECT "id", count(DISTINCT "runner")::int AS "running" FROM "up" WHERE "id" <> "runner"
GROUP BY "id"`;

const runningBelow = async (
  userId: number,
  running: Array<string>,
): Promise<Map<string, number>> => {
  if (running.length === 0) return new Map();
  const rows = await sequelize.query<{ id: string; running: number }>(RUNNING_BELOW_SQL, {
    bind: [userId, running],
    type: QueryTypes.SELECT,
  });
  return new Map(rows.map((row) => [row.id, row.running]));
};

const baseView = (
  session: Session,
  activity: RunActivity,
  { account, verifiesTaskId, hubVerifier, observes, dispatched }: Omit<ViewReads, 'agentsRunning'>,
): Omit<SessionView, 'agentsRunning' | 'active'> => ({
  id: session.id,
  title: session.title,
  agentId: session.agentId,
  projectId: session.projectId,
  noProject: session.noProject,
  retired: session.retired,
  replacedBySessionId: session.replacedBySessionId,
  parentSessionId: session.parentSessionId,
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
  state: activity.state,
  // read from the same state as `state`, so the two never disagree within one row
  pause: pauseOf(session.paused && !session.retired, activity.state !== 'idle'),
  openToolName: waitingToolOf(session, activity),
  hold: holdOf(session),
  // a parent the owner set by handing the session over, never a dispatcher (handover.ts)
  handedTo: session.handedOver ? session.parentSessionId : null,
  // a verifier has no parent on purpose, so "no parent" does not mean the owner started it
  // the brief marks an agent's dispatch for good, though its parent link can be nulled
  dispatched,
  verifiesTaskId: verifiesTaskId ?? null,
  observes,
  hubVerifier,
  lastOutcome: activity.lastOutcome,
  lastRunAt: activity.lastRunAt?.toISOString() ?? null,
  runCount: activity.runCount,
  asking: isAsking(session.id),
  askingOwner: activity.askingOwner,
  mode: session.mode,
  pinnedAccountId: session.pinnedAccountId,
  accountId: account?.accountId ?? null,
  accountName: account?.accountName ?? null,
  accountSource: account?.source ?? 'default',
});

interface ViewReads {
  account: EffectiveAccount | undefined;
  verifiesTaskId: number | undefined;
  hubVerifier: SessionView['hubVerifier'];
  observes: string | null;
  dispatched: boolean;
  agentsRunning: number;
}

const toView = (
  session: Session,
  activity: RunActivity,
  { account, verifiesTaskId, hubVerifier, observes, dispatched, agentsRunning }: ViewReads,
): SessionView => ({
  ...baseView(session, activity, { account, verifiesTaskId, hubVerifier, observes, dispatched }),
  agentsRunning,
  active: activity.state !== 'idle' || agentsRunning > 0,
});

// The session each of `ids` that is an observer watches, from its observerSessions row. An observer
// an earlier rollover replaced has no row left, so it is absent here.
const observedRootsOf = async (ids: ReadonlyArray<string>): Promise<Map<string, string>> => {
  if (ids.length === 0) return new Map();
  const rows = await sequelize.query<{ sessionId: string; rootSessionId: string }>(
    `SELECT "sessionId", "rootSessionId" FROM "observerSessions" WHERE "sessionId" = ANY($1::uuid[])`,
    { bind: [[...ids]], type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.sessionId, row.rootSessionId]));
};

const verificationsOf = async (
  ids: ReadonlyArray<string>,
): Promise<Array<{ sessionId: string; taskId: number; lens: string }>> =>
  sequelize.query(
    `SELECT "sessionId", "taskId"::int AS "taskId", "lens" FROM "taskVerifications" WHERE "sessionId" = ANY($1::uuid[])`,
    { bind: [[...ids]], type: QueryTypes.SELECT },
  );

// The sessions of one answer are one user's: every read here is scoped to the caller.
const viewsOfRows = async (rows: Array<SessionRow>): Promise<Array<SessionView>> => {
  const sessions = rows.map(({ session }) => session);
  const ids = sessions.map((session) => session.id);
  const userId = sessions[0]?.userId ?? null;
  const running = userId === null ? [] : runningSessionIds(userId);
  const [activity, accounts, verifications, below, watched] = await Promise.all([
    runActivity(ids),
    userId === null ? new Map<string, EffectiveAccount>() : effectiveAccounts(userId, ids),
    verificationsOf(ids),
    userId === null ? new Map<string, number>() : runningBelow(userId, running),
    observedRootsOf(ids),
  ]);
  const verifies = new Map(verifications.map((row) => [row.sessionId, row.taskId]));
  const hubVerifiers = new Map(verifications.map((row) => [row.sessionId, { lens: row.lens }]));
  return rows.map(({ session, dispatched }) =>
    toView(session, activity.get(session.id) ?? NO_ACTIVITY, {
      account: accounts.get(session.id),
      verifiesTaskId: verifies.get(session.id),
      hubVerifier: hubVerifiers.get(session.id) ?? null,
      observes: watched.get(session.id) ?? null,
      dispatched,
      agentsRunning: below.get(session.id) ?? 0,
    }),
  );
};

interface SessionRow {
  session: Session;
  dispatched: boolean;
}

const viewsOf = async (sessions: Array<Session>): Promise<Array<SessionView>> =>
  viewsOfRows(sessions.map((session) => ({ session, dispatched: session.originalBrief !== null })));

const DISPATCHED_FLAG = 'dispatched';

const SESSION_VIEW_COLUMNS: FindAttributeOptions = [
  'id',
  'userId',
  'title',
  'agentId',
  'projectId',
  'noProject',
  'retired',
  'replacedBySessionId',
  'parentSessionId',
  'contextTokens',
  'contextWindow',
  'createdAt',
  'updatedAt',
  'paused',
  'ownerHold',
  'agentHold',
  'pausedByAgentId',
  'holdStopped',
  'handedOver',
  'mode',
  'pinnedAccountId',
  [literal('"originalBrief" IS NOT NULL'), DISPATCHED_FLAG],
];

const viewsOfListed = async (sessions: Array<Session>): Promise<Array<SessionView>> =>
  viewsOfRows(
    sessions.map((session) => ({
      session,
      dispatched: session.getDataValue(DISPATCHED_FLAG as never) === true,
    })),
  );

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

// The sessions among `rootIds` that are the user's and every session below any of them, each once,
// in one query; UNION, as in sessionsBelow.
export const sessionsAtAndBelow = async (
  userId: number,
  rootIds: ReadonlyArray<string>,
): Promise<Array<string>> => {
  if (rootIds.length === 0) return [];
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "down" AS (
       SELECT "id" FROM "sessions" WHERE "id" = ANY($2::uuid[]) AND "userId" = $1
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = $1
     )
     SELECT "id" FROM "down"`,
    { bind: [userId, [...rootIds]], type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

/*
 * Every session below the session, at any depth, the session itself left out: the ones its agent
 * dispatched or consulted, the ones those dispatched in turn, and so on down the parent links. The
 * walk is UNION, not UNION ALL, so a cycle someone wrote into the table by hand ends it instead of
 * looping, as in TREE_SQL. With skipHandedOver, a session the owner handed over (handover.ts) is
 * the owner's own top-level session: it and everything below it are left out, as findAllSessions
 * topLevel counts it a top lead.
 */
export const sessionsBelow = async (
  userId: number,
  rootId: string,
  { skipHandedOver = false }: { skipHandedOver?: boolean } = {},
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "down" AS (
       SELECT "id" FROM "sessions"
       WHERE "parentSessionId" = :rootId AND "userId" = :userId
         AND (NOT :skipHandedOver OR "handedOver" = false)
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
       WHERE NOT :skipHandedOver OR "s"."handedOver" = false
     )
     SELECT "id" FROM "down" WHERE "id" <> :rootId`,
    { replacements: { rootId, userId, skipHandedOver }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

/*
 * The session, every session it was handed off to or replaced and every one that handed off to or
 * was replaced by it (any number of links either way, a hand-off chain), and every session below
 * any of those at any depth: the scope of what "this session's work" means to the owner, since a
 * hand-off moves the old session's children to its successor but leaves what the old session made
 * with the old session. Both walks are UNION, as in sessionsBelow, so a cycle written by hand ends
 * them. O(n) time and memory in the sessions reached; empty for a root that is not the user's.
 */
export const sessionsInTreeAndHandOffChain = async (
  userId: number,
  rootId: string,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "links" ("a", "b") AS (
       SELECT "id", "replacedBySessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacedBySessionId" IS NOT NULL
       UNION
       SELECT "id", "replacesSessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacesSessionId" IS NOT NULL
     ), "chain" AS (
       SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
       UNION
       SELECT CASE WHEN "links"."a" = "chain"."id" THEN "links"."b" ELSE "links"."a" END
       FROM "links" JOIN "chain" ON "links"."a" = "chain"."id" OR "links"."b" = "chain"."id"
     ), "down" AS (
       SELECT "id" FROM "chain"
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
     )
     SELECT "id" FROM "down"`,
    { replacements: { rootId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

const VERIFIER_SESSION_IDS = `(SELECT "sessionId" FROM "taskVerifications")`;

// Newest activity first; updatedAt is bumped by every finished turn. topLevel=true keeps only the
// sessions the owner started: no parent, or one the owner handed it to (handover.ts), and never a
// verifier session, which is parentless but the hub's (board/verify.ts), nor one an agent dispatched:
// originalBrief marks that, and unlike parentSessionId it survives its dispatcher's row being
// deleted (the FK nulls the parent). Rows from before migration 128 have no brief and are not
// caught by it. An observer session (mode observe) is parentless too, and is listed under the
// session it watches (observes), not as a row of its own. An invalid query throws ValiError (400).
export const findAllSessions = async (
  userId: number,
  input: unknown = {},
): Promise<{ sessions: Array<SessionView>; truncated: boolean }> => {
  const query = v.parse(SessionsQuerySchema, input);
  const { where, truncated } = await whereOfSessionsQuery(userId, query);
  return {
    truncated,
    sessions: await viewsOfListed(
      await Session.findAll({
        attributes: SESSION_VIEW_COLUMNS,
        where,
        order: [['updatedAt', 'DESC']],
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      }),
    ),
  };
};

const whereOfSessionsQuery = async (
  userId: number,
  { topLevel, roots, projectLeads, ids, ancestors, running, sinceMinutes }: SessionsQuery,
): Promise<{ where: WhereOptions; truncated: boolean }> => {
  if (ids !== undefined) {
    const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
    const listed = ancestors === 'true' ? await idsWithAncestors(userId, wanted) : wanted;
    return { where: { userId, id: { [Op.in]: listed } }, truncated: false };
  }
  if (running === 'true') {
    const { ids: listed, truncated } = await runningWindowIds(
      userId,
      sinceMinutes ?? SESSIONS_SINCE_MINUTES_DEFAULT,
    );
    return { where: { userId, id: { [Op.in]: listed } }, truncated };
  }
  if (projectLeads !== undefined) {
    return {
      where: { userId, id: { [Op.in]: await projectLeadIds(userId, projectLeads) } },
      truncated: false,
    };
  }
  if (roots === 'true') {
    return {
      truncated: false,
      where: { userId, [Op.or]: [{ parentSessionId: null }, { handedOver: true }] },
    };
  }
  if (topLevel === 'true') {
    return {
      truncated: false,
      where: {
        userId,
        [Op.or]: [{ parentSessionId: null }, { handedOver: true }],
        originalBrief: null,
        id: { [Op.notIn]: literal(VERIFIER_SESSION_IDS) },
        mode: { [Op.ne]: 'observe' },
      },
    };
  }
  return { where: { userId }, truncated: false };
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
const toTreeEntry = (
  view: SessionView,
  costs: Map<string, TreeRow>,
  extras: Map<string, TreeExtras>,
): SessionTreeEntry => ({
  ...view,
  ownCostMicros: costs.get(view.id)?.ownCostMicros ?? 0,
  subtreeCostMicros: costs.get(view.id)?.subtreeCostMicros ?? 0,
  suggestionsReceived: extras.get(view.id)?.suggestionsReceived ?? 0,
  observers: extras.get(view.id)?.observers ?? [],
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
  const views = await viewsOf(ordered);
  const extras = await treeExtrasOf(userId, views);
  return views.map((view) => toTreeEntry(view, costs, extras));
};

/*
 * Sends the owner the session's tree entry as it is now, one rowUpdated of kind session. Read when the
 * push runs, not when it was asked for, and never two reads of one session at once: a change that
 * comes while the view is being read is read once more after, so the last row sent is never older
 * than the last change, however the reads finish. A session deleted since has nothing to send, and
 * nothing is read while the owner has no client connected. Never throws and is not awaited: a push
 * that fails is logged, and the client reads over GET on load and on every reconnect
 * (.claude/rules/transport-and-state.md).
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
      if (!hasListener(userId)) return;
      const session = await Session.findOne({ where: { id: sessionId, userId } });
      if (session === null) return;
      const [costs, views] = await Promise.all([treeCosts(userId, sessionId), viewsOf([session])]);
      const extras = await treeExtrasOf(userId, views);
      for (const view of views) {
        publishRowUpdated(userId, {
          type: 'rowUpdated',
          kind: 'session',
          row: toTreeEntry(view, costs, extras),
        });
      }
    } while (pushing.get(sessionId) === true);
  } finally {
    pushing.delete(sessionId);
  }
};

export const publishObserversChanged = (userId: number, rootSessionId: string): void => {
  if (!hasListener(userId)) return;
  carrierOfRoot(rootSessionId)
    .then(async (carrierId) => pushView(userId, carrierId))
    .catch((error: unknown) => {
      console.error(`Pushing the observers of tree ${rootSessionId} failed`, error);
    });
};

const publishCarriersOfObservers = (userId: number, sessionIds: ReadonlyArray<string>): void => {
  if (!hasListener(userId)) return;
  rootsOfObserverSessions(sessionIds)
    .then((roots) => {
      for (const root of roots) {
        if (root.userId === userId) publishObserversChanged(userId, root.rootSessionId);
      }
    })
    .catch((error: unknown) => {
      console.error('Pushing the trees of observer sessions failed', error);
    });
};

export const publishSessionUpdated = (userId: number, sessionId: string): void => {
  pushView(userId, sessionId).catch((error: unknown) => {
    console.error(`Pushing session ${sessionId} failed`, error);
  });
  publishCarriersOfObservers(userId, [sessionId]);
};

/*
 * What each of these sessions cost on its own and with everything below it, in one query: TREE_SQL
 * with the roots given instead of one root's whole tree. UNION, for the same reason as there.
 */
const COSTS_SQL = `
WITH RECURSIVE "below" ("ancestor", "id") AS (
  SELECT "id", "id" FROM "sessions" WHERE "userId" = $1 AND "id" = ANY($2::uuid[])
  UNION
  SELECT "below"."ancestor", "s"."id" FROM "sessions" AS "s"
  JOIN "below" ON "s"."parentSessionId" = "below"."id" AND "s"."userId" = $1
), "own" AS (
  SELECT "d"."id", COALESCE(sum("u"."costMicros"), 0)::bigint AS "cost"
  FROM (SELECT DISTINCT "id" FROM "below") AS "d"
  LEFT JOIN "usage" AS "u" ON "u"."sessionId" = "d"."id"
  GROUP BY "d"."id"
)
SELECT "below"."ancestor" AS "id", max("mine"."cost") AS "ownCostMicros",
  sum("own"."cost")::bigint AS "subtreeCostMicros"
FROM "below"
JOIN "own" ON "own"."id" = "below"."id"
JOIN "own" AS "mine" ON "mine"."id" = "below"."ancestor"
GROUP BY "below"."ancestor"`;

// The most sessions one batched read takes; a bigger set is pushed in several.
const PUSH_BATCH = 200;

const pushBatch = async (userId: number, ids: Array<string>): Promise<void> => {
  // a session already being read is read once more after, by its own push (pushView)
  for (const id of ids) if (pushing.has(id)) pushing.set(id, true);
  const free = ids.filter((id) => !pushing.has(id));
  if (free.length === 0) return;
  for (const id of free) pushing.set(id, false);
  try {
    const [sessions, rows] = await Promise.all([
      Session.findAll({ where: { userId, id: free } }),
      sequelize.query<TreeRow>(COSTS_SQL, { bind: [userId, free], type: QueryTypes.SELECT }),
    ]);
    const costs = new Map(rows.map((row) => [row.id, row]));
    const views = await viewsOf(sessions);
    const extras = await treeExtrasOf(userId, views);
    for (const view of views) {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'session',
        row: toTreeEntry(view, costs, extras),
      });
    }
  } finally {
    const again = free.filter((id) => pushing.get(id) === true);
    for (const id of free) pushing.delete(id);
    for (const id of again) publishSessionUpdated(userId, id);
  }
};

/*
 * publishSessionUpdated for many sessions at once, read in a few queries per PUSH_BATCH sessions
 * rather than a few per session: for a change that moves many sessions together (an account change,
 * sessionAccount.ts). The same promise holds: never two reads of one session at once, and a change
 * during a read is read again after. Never throws and is not awaited.
 */
export const publishSessionsUpdated = (userId: number, ids: ReadonlyArray<string>): void => {
  const unique = [...new Set(ids)];
  publishCarriersOfObservers(userId, unique);
  for (let start = 0; start < unique.length; start += PUSH_BATCH) {
    pushBatch(userId, unique.slice(start, start + PUSH_BATCH)).catch((error: unknown) => {
      console.error(`Pushing ${unique.length} sessions failed`, error);
    });
  }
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

const publishSessionsAbove = (userId: number, sessionId: string): void => {
  if (!hasListener(userId)) return;
  sequelize
    .query<{ id: string; userId: number }>(ANCESTRY_SQL, {
      replacements: { sessionId },
      type: QueryTypes.SELECT,
    })
    .then((rows) => {
      for (const { id } of rows) if (id !== sessionId) publishSessionUpdated(userId, id);
    })
    .catch((error: unknown) => {
      console.error(`Pushing the sessions above ${sessionId} failed`, error);
    });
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
  onRunChange((userId, sessionId) => {
    publishSessionUpdated(userId, sessionId);
    publishSessionsAbove(userId, sessionId);
  });
  // a pausing session's view names the call it waits on, so it changes with the call
  onToolCallsChange((sessionId) => {
    const owner = runningStarter(sessionId)?.owner;
    if (owner !== undefined && isPaused(sessionId)) publishSessionUpdated(owner.userId, sessionId);
  });
  onUsageRecorded(publishSessionAndAbove);
};
