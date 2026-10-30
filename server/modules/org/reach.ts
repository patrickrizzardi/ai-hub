import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * What the org chart lets an agent reach through its hub tools (modules/sessions/hubOps.ts). Reach
 * is direct: an agent's seat reaches the seats its own delegate lines are drawn to, and no further
 * (a seat two levels down is its lead's to dispatch). Consult lines grant no dispatch. An agent
 * whose definition has no seat reaches nothing. Read on every call, so a line drawn or removed
 * applies to the next tool call of a run already going.
 */

// A seat the caller's seat delegates to.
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

/*
 * A session the caller may address, with its seat: one the caller's own session dispatched, whose
 * definition the caller's seat still has a delegate line to. null for any other session: a
 * grandchild, a sibling, a session the user started, another user's, or one whose line was removed.
 */
export const addressableTarget = async (
  caller: { userId: number; sessionId: string; agentId: number },
  targetId: string,
): Promise<DelegateTarget | null> => {
  const [row] = await sequelize.query<DelegateTarget>(
    `SELECT "t"."agentId", "a"."name", "to"."maxRunning"
     FROM "sessions" AS "t"
     JOIN "orgSeats" AS "to" ON "to"."agentId" = "t"."agentId" AND "to"."userId" = "t"."userId"
     JOIN "orgLines" AS "l" ON "l"."toSeatId" = "to"."id" AND "l"."kind" = 'delegate'
     JOIN "orgSeats" AS "from" ON "from"."id" = "l"."fromSeatId" AND "from"."agentId" = :callerAgentId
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
