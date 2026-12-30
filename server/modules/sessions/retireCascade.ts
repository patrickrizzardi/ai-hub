import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import { LibraryError } from '../library/errors';
import { runActivity } from './runState';
import { sessionsBelow } from './sessions';

/*
 * The cascade of the owner's Retire (sessionEdit.ts): retiring a session retires every session below
 * it, at any depth (the current parentSessionId tree, sessions.ts sessionsBelow), so dispatched
 * agents the owner never sees do not pile up. Only the owner's retire cascades: a hand-off retires the
 * old session (handOff.ts) with its sub-agents moved to the successor and still working, and a
 * replacement dispatch (dispatch_agent replacesSessionId) retires nothing, so neither calls this.
 *
 * It is refused while any session below has an open run, read the way the session list reads its
 * state (runState.ts runActivity), so the refusal matches what the owner sees. The check and the
 * write are not one atomic step: a run opening between them is retired with its session, as a retire
 * of a session with a run going always was.
 *
 * A session the owner handed over (handover.ts) is the owner's own top-level session, so the cascade
 * skips it and its whole subtree: neither retired nor counted in the refusal.
 *
 * The observer sessions of a retired chat (observerSessions rows whose rootSessionId is the chat, or
 * any session of its hand-off chain) go with it and come back with it (observerSessionsOf,
 * reviveObserversOf), so a live observer never keeps a retired chat in the owner's list.
 */

// A sub-agent that is running, for the refusal text.
interface RunningBelow {
  id: string;
  title: string | null;
  agentName: string | null;
}

const describeRunning = ({ id, title, agentName }: RunningBelow): string =>
  `"${title ?? 'untitled'}" (${agentName ?? 'no agent'}, session ${id})`;

/*
 * The ids of the sessions below the root, or a 'conflict' LibraryError naming each one with an open
 * run when there is one. O(n) over the tree: one recursive query, one runs query, and the agents of
 * the running ones only.
 */
export const sessionsToRetireBelow = async (
  userId: number,
  rootId: string,
): Promise<Array<string>> => {
  const below = await sessionsBelow(userId, rootId, { skipHandedOver: true });
  if (below.length === 0) return below;
  const activity = await runActivity(below);
  const runningIds = below.filter((id) => (activity.get(id)?.state ?? 'idle') !== 'idle');
  if (runningIds.length === 0) return below;
  const rows = await Session.findAll({
    attributes: ['id', 'title', 'agentId'],
    where: { userId, id: runningIds },
  });
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId, id: rows.flatMap(({ agentId }) => (agentId === null ? [] : [agentId])) },
  });
  const agentNames = new Map(agents.map(({ id, name }) => [id, name]));
  const running = rows.map(({ id, title, agentId }) => ({
    id,
    title,
    agentName: agentId === null ? null : (agentNames.get(agentId) ?? null),
  }));
  throw new LibraryError(
    `Not retired: ${running.length === 1 ? 'a sub-agent is' : 'sub-agents are'} still running: ${running.map(describeRunning).join('; ')}. Wait for ${running.length === 1 ? 'it' : 'them'} to finish or stop ${running.length === 1 ? 'it' : 'them'}, then retire again.`,
    'conflict',
  );
};

/*
 * Retires these sessions that are not retired yet, in the caller's transaction, and answers the ids it
 * changed (the ones whose holds then end and whose rows are pushed). A raw update leaves updatedAt
 * alone, as the owner's retire does: updatedAt is the session's last activity.
 */
export const retireSessions = async (
  userId: number,
  ids: ReadonlyArray<string>,
  transaction: Transaction,
): Promise<Array<string>> => {
  if (ids.length === 0) return [];
  const rows = await sequelize.query<{ id: string }>(
    `UPDATE "sessions" SET "retired" = true
     WHERE "userId" = $1 AND "id" = ANY($2::uuid[]) AND "retired" = false
     RETURNING "id"`,
    { bind: [userId, [...ids]], type: QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => row.id);
};

export const reviveSessions = async (
  userId: number,
  ids: ReadonlyArray<string>,
): Promise<Array<string>> => {
  if (ids.length === 0) return [];
  const rows = await sequelize.query<{ id: string }>(
    `UPDATE "sessions" SET "retired" = false
     WHERE "userId" = $1 AND "id" = ANY($2::uuid[]) AND "retired" = true
     RETURNING "id"`,
    { bind: [userId, [...ids]], type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

const WATCHED_CHATS = `
  "links" ("a", "b") AS (
    SELECT "id", "replacedBySessionId" FROM "sessions"
    WHERE "userId" = $1 AND "replacedBySessionId" IS NOT NULL
    UNION
    SELECT "id", "replacesSessionId" FROM "sessions"
    WHERE "userId" = $1 AND "replacesSessionId" IS NOT NULL
  ), "chain" ("id") AS (
    SELECT "id" FROM "sessions" WHERE "id" = $2 AND "userId" = $1
    UNION
    SELECT CASE WHEN "links"."a" = "chain"."id" THEN "links"."b" ELSE "links"."a" END
    FROM "links" JOIN "chain" ON "links"."a" = "chain"."id" OR "links"."b" = "chain"."id"
  ), "watchedChats" ("id") AS (
    SELECT "sessions"."id" FROM "sessions" JOIN "chain" ON "chain"."id" = "sessions"."id"
    WHERE "sessions"."parentSessionId" IS NULL
  )`;

// The sessions that currently observe this chat, from their observerSessions rows.
export const observerSessionsOf = async (
  userId: number,
  chatSessionId: string,
  transaction?: Transaction,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ sessionId: string }>(
    `WITH RECURSIVE ${WATCHED_CHATS}
     SELECT "sessionId" FROM "observerSessions"
     WHERE "userId" = $1 AND "rootSessionId" IN (SELECT "id" FROM "watchedChats")`,
    {
      bind: [userId, chatSessionId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  return rows.map((row) => row.sessionId);
};

/*
 * Brings back the retired observer sessions of a chat that came back, and answers the ids it
 * changed. A raw update leaves updatedAt alone, as retiring does.
 */
export const reviveObserversOf = async (
  userId: number,
  chatSessionId: string,
  transaction?: Transaction,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE ${WATCHED_CHATS}
     UPDATE "sessions" SET "retired" = false
     WHERE "userId" = $1 AND "retired" = true
       AND "id" IN (SELECT "sessionId" FROM "observerSessions"
                    WHERE "userId" = $1 AND "rootSessionId" IN (SELECT "id" FROM "watchedChats"))
     RETURNING "id"`,
    {
      bind: [userId, chatSessionId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  return rows.map((row) => row.id);
};
