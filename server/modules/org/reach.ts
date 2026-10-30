import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SessionMode } from '../../../shared/validation/Session';

/*
 * What the org chart lets an agent reach through its hub tools (modules/sessions/hubOps.ts). Reach
 * is direct: an agent's seat reaches the seats its own delegate lines are drawn to, and no further
 * (a seat two levels down is its lead's to dispatch). Consult lines grant no dispatch: a consult
 * line between two seats, drawn in either direction, lets each ask the other's definition questions
 * as a read-only consultant (consult_agent), and nothing else. An agent whose definition has no
 * seat reaches nothing. Read on every call, so a line drawn or removed applies to the next tool
 * call of a run already going.
 */

// A seat the caller's seat delegates to, or may consult.
export interface DelegateTarget {
  agentId: number;
  // the agent's name, for the messages the dispatching agent reads
  name: string;
  // the seat's cap on running sessions of this definition; null is no cap
  maxRunning: number | null;
}

export interface DelegateReach {
  // false when the caller's definition has no seat in the chart
  seated: boolean;
  // by name, then agent id
  targets: Array<DelegateTarget>;
}

interface ReachRow {
  agentId: number | null;
  name: string | null;
  maxRunning: number | null;
}

export const delegateReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT "to"."agentId", "a"."name", "to"."maxRunning"
     FROM "orgSeats" AS "from"
     LEFT JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "from"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "to" ON "to"."id" = "l"."toSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "to"."agentId"
     WHERE "from"."agentId" = :agentId AND "from"."userId" = :userId
     ORDER BY "a"."name", "to"."agentId"`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return {
    seated: rows.length > 0,
    targets: rows.flatMap(({ agentId: target, name, maxRunning }) =>
      target === null || name === null ? [] : [{ agentId: target, name, maxRunning }],
    ),
  };
};

// The seats with a delegate line to the caller's seat: the agents that may dispatch it, and so the
// ones it may ask (ask_agent), when one of them dispatched it.
export const delegatorReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT "above"."agentId", "a"."name", "above"."maxRunning"
     FROM "orgSeats" AS "me"
     LEFT JOIN "orgLines" AS "l" ON "l"."toSeatId" = "me"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "above" ON "above"."id" = "l"."fromSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "above"."agentId"
     WHERE "me"."agentId" = :agentId AND "me"."userId" = :userId
     ORDER BY "a"."name", "above"."agentId"`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return {
    seated: rows.length > 0,
    targets: rows.flatMap(({ agentId: target, name, maxRunning }) =>
      target === null || name === null ? [] : [{ agentId: target, name, maxRunning }],
    ),
  };
};

// The seats the caller's seat has a consult line with, either direction, each once.
export const consultReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT DISTINCT "other"."agentId", "a"."name", "other"."maxRunning"
     FROM "orgSeats" AS "me"
     LEFT JOIN "orgLines" AS "l" ON "l"."kind" = 'consult'
       AND ("l"."fromSeatId" = "me"."id" OR "l"."toSeatId" = "me"."id")
     LEFT JOIN "orgSeats" AS "other" ON "other"."id" =
       CASE WHEN "l"."fromSeatId" = "me"."id" THEN "l"."toSeatId" ELSE "l"."fromSeatId" END
     LEFT JOIN "agents" AS "a" ON "a"."id" = "other"."agentId"
     WHERE "me"."agentId" = :agentId AND "me"."userId" = :userId
     ORDER BY "a"."name", "other"."agentId"`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return {
    seated: rows.length > 0,
    targets: rows.flatMap(({ agentId: target, name, maxRunning }) =>
      target === null || name === null ? [] : [{ agentId: target, name, maxRunning }],
    ),
  };
};

// A session the caller may address, with its seat and the session's mode.
export type AddressedTarget = DelegateTarget & { mode: SessionMode };

/*
 * A session the caller may address, with its seat: one the caller's own session started, along a
 * line the caller's seat still has to its definition. A work session needs a delegate line from
 * the caller's seat to its seat; a consultant (mode consult) a consult line between the two, in
 * either direction. null for any other session: a grandchild, a sibling, a session the user
 * started, another user's, or one whose line was removed.
 */
export const addressableTarget = async (
  caller: { userId: number; sessionId: string; agentId: number },
  targetId: string,
): Promise<AddressedTarget | null> => {
  const [row] = await sequelize.query<AddressedTarget>(
    `SELECT "t"."agentId", "a"."name", "to"."maxRunning", "t"."mode"
     FROM "sessions" AS "t"
     JOIN "orgSeats" AS "to" ON "to"."agentId" = "t"."agentId" AND "to"."userId" = "t"."userId"
     JOIN "orgSeats" AS "from" ON "from"."agentId" = :callerAgentId AND "from"."userId" = "t"."userId"
     JOIN "orgLines" AS "l" ON
       ("t"."mode" = 'work' AND "l"."kind" = 'delegate'
         AND "l"."fromSeatId" = "from"."id" AND "l"."toSeatId" = "to"."id")
       OR ("t"."mode" = 'consult' AND "l"."kind" = 'consult'
         AND (("l"."fromSeatId" = "from"."id" AND "l"."toSeatId" = "to"."id")
           OR ("l"."fromSeatId" = "to"."id" AND "l"."toSeatId" = "from"."id")))
     JOIN "agents" AS "a" ON "a"."id" = "t"."agentId"
     WHERE "t"."id" = :targetId AND "t"."userId" = :userId AND "t"."parentSessionId" = :callerId
     LIMIT 1`,
    {
      replacements: {
        userId: caller.userId,
        callerId: caller.sessionId,
        callerAgentId: caller.agentId,
        targetId,
      },
      type: QueryTypes.SELECT,
    },
  );
  return row ?? null;
};
