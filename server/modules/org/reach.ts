import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { hubTools } from '../../../shared/validation/Claude';
import type { HubToolName } from '../../../shared/validation/Claude';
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
  // the line's startup back brief switch; only a delegate line can have it on
  backBrief: boolean;
  // the line's closing checklist switch; only a delegate line's is read
  closingChecklist: boolean;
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
  backBrief: boolean | null;
  closingChecklist: boolean | null;
}

// The rows as targets: a seat-only row (no line) is the caller's seat with nothing reached.
const targetsOf = (rows: Array<ReachRow>): Array<DelegateTarget> =>
  rows.flatMap(({ agentId, name, maxRunning, backBrief, closingChecklist }) =>
    agentId === null || name === null
      ? []
      : [
          {
            agentId,
            name,
            maxRunning,
            backBrief: backBrief === true,
            closingChecklist: closingChecklist === true,
          },
        ],
  );

export const delegateReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT "to"."agentId", "a"."name", "to"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "from"
     LEFT JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "from"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "to" ON "to"."id" = "l"."toSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "to"."agentId"
     WHERE "from"."agentId" = :agentId AND "from"."userId" = :userId
     ORDER BY "a"."name", "to"."agentId"`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return { seated: rows.length > 0, targets: targetsOf(rows) };
};

// The seats with a delegate line to the caller's seat: the agents that may dispatch it, and so the
// ones it may ask (ask_agent), when one of them dispatched it.
export const delegatorReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT "above"."agentId", "a"."name", "above"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "me"
     LEFT JOIN "orgLines" AS "l" ON "l"."toSeatId" = "me"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "above" ON "above"."id" = "l"."fromSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "above"."agentId"
     WHERE "me"."agentId" = :agentId AND "me"."userId" = :userId
     ORDER BY "a"."name", "above"."agentId"`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return { seated: rows.length > 0, targets: targetsOf(rows) };
};

// The seats the caller's seat has a consult line with, either direction, each once.
export const consultReach = async (userId: number, agentId: number): Promise<DelegateReach> => {
  const rows = await sequelize.query<ReachRow>(
    `SELECT DISTINCT "other"."agentId", "a"."name", "other"."maxRunning", "l"."backBrief", "l"."closingChecklist"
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
  return { seated: rows.length > 0, targets: targetsOf(rows) };
};

/*
 * The hub tools the agent's seat is granted by its own direct lines, in hubTools order: the tools
 * of a dispatcher (dispatch_agent, list_agents, wait_for_agents, agent_status, stop_agent,
 * pause_agent, resume_agent, answer_agent) for a seat with delegate lines out, ask_agent for one
 * with a delegate line in, consult_agent for one with a consult line at either end, and the union
 * for a seat with several. None for no seat, or a seat with no lines. The lines are the only
 * source: a hub tool named on the agent's definition grants nothing. Reach is still checked on every call (above), so a grant fixed at a session's
 * start never reaches past what the chart allows now.
 */
const DISPATCHER_TOOLS: ReadonlyArray<HubToolName> = [
  'mcp__hub__dispatch_agent',
  'mcp__hub__list_agents',
  'mcp__hub__wait_for_agents',
  'mcp__hub__agent_status',
  'mcp__hub__stop_agent',
  'mcp__hub__pause_agent',
  'mcp__hub__resume_agent',
  'mcp__hub__answer_agent',
];

export const grantedHubTools = async (
  userId: number,
  agentId: number,
): Promise<Array<HubToolName>> => {
  const [down, up, consult] = await Promise.all([
    delegateReach(userId, agentId),
    delegatorReach(userId, agentId),
    consultReach(userId, agentId),
  ]);
  const granted = new Set<HubToolName>([
    ...(down.targets.length > 0 ? DISPATCHER_TOOLS : []),
    ...(up.targets.length > 0 ? ['mcp__hub__ask_agent' as const] : []),
    ...(consult.targets.length > 0 ? ['mcp__hub__consult_agent' as const] : []),
  ]);
  return hubTools.filter((name) => granted.has(name));
};

// A session the caller may address, with its seat and the session's mode.
export type AddressedTarget = DelegateTarget & { mode: SessionMode };

/*
 * A session the caller may address, with its seat: one the caller's own session started, along a
 * line the caller's seat still has to its definition. A work or brief session needs a delegate line
 * from the caller's seat to its seat; a consultant (mode consult) a consult line between the two, in
 * either direction. null for any other session: a grandchild, a sibling, a session the user
 * started, another user's, or one whose line was removed.
 */
export const addressableTarget = async (
  caller: { userId: number; sessionId: string; agentId: number },
  targetId: string,
): Promise<AddressedTarget | null> => {
  const [row] = await sequelize.query<AddressedTarget>(
    `SELECT "t"."agentId", "a"."name", "to"."maxRunning", "l"."backBrief", "l"."closingChecklist", "t"."mode"
     FROM "sessions" AS "t"
     JOIN "orgSeats" AS "to" ON "to"."agentId" = "t"."agentId" AND "to"."userId" = "t"."userId"
     JOIN "orgSeats" AS "from" ON "from"."agentId" = :callerAgentId AND "from"."userId" = "t"."userId"
     JOIN "orgLines" AS "l" ON
       ("t"."mode" IN ('work', 'brief') AND "l"."kind" = 'delegate'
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
