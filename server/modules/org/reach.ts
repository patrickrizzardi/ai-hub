import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  alwaysOnHubTools,
  codingAgentHubTools,
  derivedCiHubTools,
  derivedProofHubTools,
  holdsCiReadTool,
  holdsPrReadTool,
  holdsCodingTool,
  libraryChangeHubTools,
  libraryWriteHubTools,
  hubTools,
  isAttachedHubTool,
  isHubTool,
} from '../../../shared/validation/Claude';
import type {
  HubToolName,
  SshAccessHubToolName,
  SshRequestHubToolName,
} from '../../../shared/validation/Claude';
import { boardHeldTools } from '../../../shared/validation/Board';
import type { BoardScope, TaskStatus } from '../../../shared/validation/Board';
import type { OrgLineKind } from '../../../shared/validation/Org';
import type { SessionMode } from '../../../shared/validation/Session';
import { toolsGrantedByLines } from '../../../shared/utils/orgChart';
import { receivesRunbookFor } from '../claude/context/loadContext';
import { sshToolsForAgents } from '../hostAccess/sshAccess';
import { sshRequestToolsForAgents } from '../hostAccess/sshRequestAvailability';

/*
 * What the org chart lets an agent reach through its hub tools (modules/sessions/hubOps.ts). Reach
 * is direct: an agent's seat reaches the seats its own delegate lines are drawn to, and no further
 * (a seat two levels down is its lead's to dispatch). Consult lines grant no dispatch: a consult
 * line between two seats, drawn in either direction, lets each ask the other's definition questions
 * as a read-only consultant (consult_agent), and nothing else. An agent whose definition has no
 * seat reaches nothing. Read on every call, so a line drawn or removed applies to the next tool
 * call of a run already going. The hub tools are granted here too (grantedHubTools): by the lines,
 * the attach-granted ones by the agent's own tool list, and the board tools by its board settings.
 */

// A seat the caller's seat delegates to, or may consult.
export interface DelegateTarget {
  agentId: number;
  // the agent's name, for the messages the dispatching agent reads
  name: string;
  // one line saying what the agent is for; null when the owner wrote none
  description: string | null;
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
  askingAgentId: number;
  agentId: number | null;
  name: string | null;
  description: string | null;
  maxRunning: number | null;
  backBrief: boolean | null;
  closingChecklist: boolean | null;
}

// The rows as targets: a seat-only row (no line) is the caller's seat with nothing reached.
const targetsOf = (rows: Array<ReachRow>): Array<DelegateTarget> =>
  rows.flatMap(({ agentId, name, description, maxRunning, backBrief, closingChecklist }) =>
    agentId === null || name === null
      ? []
      : [
          {
            agentId,
            name,
            description,
            maxRunning,
            backBrief: backBrief === true,
            closingChecklist: closingChecklist === true,
          },
        ],
  );

const reachByAgent = (
  agentIds: Array<number>,
  rows: Array<ReachRow>,
): Map<number, DelegateReach> => {
  const rowsByAgent = new Map<number, Array<ReachRow>>();
  for (const row of rows) {
    rowsByAgent.set(row.askingAgentId, [...(rowsByAgent.get(row.askingAgentId) ?? []), row]);
  }
  return new Map(
    agentIds.map((agentId) => {
      const own = rowsByAgent.get(agentId) ?? [];
      return [agentId, { seated: own.length > 0, targets: targetsOf(own) }];
    }),
  );
};

const reachOfOne = (reaches: Map<number, DelegateReach>, agentId: number): DelegateReach => {
  const reach = reaches.get(agentId);
  if (reach === undefined) throw new Error(`No reach was read for agent ${agentId}`);
  return reach;
};

// One query for all the agents; each agent's reach is what delegateReach answers for it.
export const delegateReaches = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, DelegateReach>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<ReachRow>(
    `SELECT "from"."agentId" AS "askingAgentId", "to"."agentId", "a"."name", "a"."description", "to"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "from"
     LEFT JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "from"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "to" ON "to"."id" = "l"."toSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "to"."agentId"
     WHERE "from"."agentId" IN (:agentIds) AND "from"."userId" = :userId
     ORDER BY "a"."name", "to"."agentId"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  return reachByAgent(agentIds, rows);
};

export const delegateReach = async (userId: number, agentId: number): Promise<DelegateReach> =>
  reachOfOne(await delegateReaches(userId, [agentId]), agentId);

/*
 * The agent and every agent its delegate lines reach at any depth: the lines out of its seat, then
 * the lines out of those seats, and so on. UNION drops a seat already reached, so a loop in the
 * chart ends the walk. Only delegate lines count: a consult line, or a line pointing up to a
 * leader, adds nothing. An agent with no seat reaches only itself.
 */
export const delegateClosure = async (userId: number, agentId: number): Promise<Set<number>> => {
  const rows = await sequelize.query<{ agentId: number }>(
    `WITH RECURSIVE "down"("seatId") AS (
       SELECT "s"."id" FROM "orgSeats" AS "s"
       WHERE "s"."agentId" = :agentId AND "s"."userId" = :userId
       UNION
       SELECT "l"."toSeatId"
       FROM "down"
       JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "down"."seatId" AND "l"."kind" = 'delegate'
     )
     SELECT DISTINCT "seat"."agentId" FROM "down"
     JOIN "orgSeats" AS "seat" ON "seat"."id" = "down"."seatId" AND "seat"."userId" = :userId`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return new Set([agentId, ...rows.map((row) => row.agentId)]);
};

// The seats with a delegate line to the caller's seat: the agents that may dispatch it, and so the
// ones it may ask (ask_agent), when one of them dispatched it.
export const delegatorReaches = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, DelegateReach>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<ReachRow>(
    `SELECT "me"."agentId" AS "askingAgentId", "above"."agentId", "a"."name", "a"."description", "above"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "me"
     LEFT JOIN "orgLines" AS "l" ON "l"."toSeatId" = "me"."id" AND "l"."kind" = 'delegate'
     LEFT JOIN "orgSeats" AS "above" ON "above"."id" = "l"."fromSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "above"."agentId"
     WHERE "me"."agentId" IN (:agentIds) AND "me"."userId" = :userId
     ORDER BY "a"."name", "above"."agentId"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  return reachByAgent(agentIds, rows);
};

export const delegatorReach = async (userId: number, agentId: number): Promise<DelegateReach> =>
  reachOfOne(await delegatorReaches(userId, [agentId]), agentId);

// The seats the caller's seat has a consult line with, either direction, each once.
export const consultReaches = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, DelegateReach>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<ReachRow>(
    `SELECT DISTINCT "me"."agentId" AS "askingAgentId", "other"."agentId", "a"."name", "a"."description", "other"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "me"
     LEFT JOIN "orgLines" AS "l" ON "l"."kind" = 'consult'
       AND ("l"."fromSeatId" = "me"."id" OR "l"."toSeatId" = "me"."id")
     LEFT JOIN "orgSeats" AS "other" ON "other"."id" =
       CASE WHEN "l"."fromSeatId" = "me"."id" THEN "l"."toSeatId" ELSE "l"."fromSeatId" END
     LEFT JOIN "agents" AS "a" ON "a"."id" = "other"."agentId"
     WHERE "me"."agentId" IN (:agentIds) AND "me"."userId" = :userId
     ORDER BY "a"."name", "other"."agentId"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  return reachByAgent(agentIds, rows);
};

export const consultReach = async (userId: number, agentId: number): Promise<DelegateReach> =>
  reachOfOne(await consultReaches(userId, [agentId]), agentId);

export const observedReaches = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, DelegateReach>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<ReachRow>(
    `SELECT DISTINCT "from"."agentId" AS "askingAgentId", "to"."agentId", "a"."name", "a"."description", "to"."maxRunning", "l"."backBrief", "l"."closingChecklist"
     FROM "orgSeats" AS "from"
     LEFT JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "from"."id" AND "l"."kind" = 'observe'
     LEFT JOIN "orgSeats" AS "to" ON "to"."id" = "l"."toSeatId"
     LEFT JOIN "agents" AS "a" ON "a"."id" = "to"."agentId"
     WHERE "from"."agentId" IN (:agentIds) AND "from"."userId" = :userId
     ORDER BY "a"."name", "to"."agentId"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  return reachByAgent(agentIds, rows);
};

export const observedReach = async (userId: number, agentId: number): Promise<DelegateReach> =>
  reachOfOne(await observedReaches(userId, [agentId]), agentId);

export const observersOf = async (userId: number, agentId: number): Promise<Array<number>> =>
  (
    await sequelize.query<{ agentId: number }>(
      `SELECT DISTINCT "from"."agentId"
       FROM "orgSeats" AS "to"
       JOIN "orgLines" AS "l" ON "l"."toSeatId" = "to"."id" AND "l"."kind" = 'observe'
       JOIN "orgSeats" AS "from" ON "from"."id" = "l"."fromSeatId"
       WHERE "to"."agentId" = :agentId AND "to"."userId" = :userId
       ORDER BY "from"."agentId"`,
      { replacements: { userId, agentId }, type: QueryTypes.SELECT },
    )
  ).map((row) => row.agentId);

// A seat above the asking seat in its chain of command, or one of that seat's consult partners.
export interface ChainSeat {
  agentId: number;
  name: string;
  description: string | null;
}

export interface ChainAncestor extends ChainSeat {
  // how many delegate lines up from the asking seat: 1 is a direct leader, a seat that may dispatch
  // it, and more is a seat above one of them
  depth: number;
  // the seat's consult partners, either direction, each once, leaving out the asking seat and every
  // seat in the chain
  consults: Array<ChainSeat>;
}

export interface ChainOfCommand {
  // the seats above the caller's, nearest first (by depth, then agent id): its leaders, theirs, and
  // so on, each once at its nearest depth
  ancestors: Array<ChainAncestor>;
  // the owner has drawn a line to a top of the chain: a seat with no delegate line into it (the
  // caller's own when it has no leaders), on any branch
  ownerAtTop: boolean;
}

// How far up the walk goes; a chart this deep is a loop the checker should have refused.
const CHAIN_DEPTH_CAP = 12;

interface ChainRow extends ChainSeat {
  rootAgentId: number;
  seatId: number;
  depth: number;
  hasLeader: boolean;
  hasOwnerLine: boolean;
}

const chainOf = (
  rows: Array<ChainRow>,
  partners: Array<ChainSeat & { seatId: number }>,
): ChainOfCommand => {
  // a loop would bring a seat round again at a greater depth: keep each seat at its nearest
  const seen = new Set<number>();
  const chain = rows.filter((row) => {
    if (seen.has(row.agentId)) return false;
    seen.add(row.agentId);
    return true;
  });
  const [self, ...above] = chain;
  if (self === undefined) return { ancestors: [], ownerAtTop: false };
  return {
    ancestors: above.map(({ seatId, depth, agentId: id, name, description }) => ({
      depth,
      agentId: id,
      name,
      description,
      consults: partners
        .filter((partner) => partner.seatId === seatId && !seen.has(partner.agentId))
        .map(({ agentId: partnerId, name: partnerName, description: partnerDescription }) => ({
          agentId: partnerId,
          name: partnerName,
          description: partnerDescription,
        })),
    })),
    ownerAtTop: chain.some((row) => !row.hasLeader && row.hasOwnerLine),
  };
};

/*
 * The seats above each of these callers' seats, following delegate lines upward through every
 * leader a seat has (the walk also holds up to a loop), in two queries however many callers there
 * are. Knowledge only: it grants nothing, and reach is still the direct lines above.
 */
export const chainsOfCommand = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, ChainOfCommand>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<ChainRow>(
    `WITH RECURSIVE "up"("rootAgentId", "seatId", "depth") AS (
       SELECT "s"."agentId", "s"."id", 0 FROM "orgSeats" AS "s"
       WHERE "s"."agentId" IN (:agentIds) AND "s"."userId" = :userId
       UNION
       SELECT "up"."rootAgentId", "l"."fromSeatId", "up"."depth" + 1
       FROM "up"
       JOIN "orgLines" AS "l" ON "l"."toSeatId" = "up"."seatId" AND "l"."kind" = 'delegate'
       WHERE "up"."depth" < :cap
     )
     SELECT "up"."rootAgentId", "up"."seatId", "up"."depth", "seat"."agentId", "a"."name", "a"."description",
       EXISTS (
         SELECT 1 FROM "orgLines" AS "above"
         WHERE "above"."toSeatId" = "up"."seatId" AND "above"."kind" = 'delegate'
       ) AS "hasLeader",
       EXISTS (
         SELECT 1 FROM "orgOwnerLines" AS "o"
         WHERE "o"."seatId" = "up"."seatId" AND "o"."userId" = :userId
       ) AS "hasOwnerLine"
     FROM "up"
     JOIN "orgSeats" AS "seat" ON "seat"."id" = "up"."seatId"
     JOIN "agents" AS "a" ON "a"."id" = "seat"."agentId"
     ORDER BY "up"."depth", "seat"."agentId"`,
    { replacements: { userId, agentIds, cap: CHAIN_DEPTH_CAP }, type: QueryTypes.SELECT },
  );
  const chainRows = new Map<number, Array<ChainRow>>();
  for (const row of rows) {
    chainRows.set(row.rootAgentId, [...(chainRows.get(row.rootAgentId) ?? []), row]);
  }
  const aboveSeatIds = [
    ...new Set(
      [...chainRows.values()].flatMap(([, ...above]) => above.map(({ seatId }) => seatId)),
    ),
  ];
  const partners =
    aboveSeatIds.length === 0
      ? []
      : await sequelize.query<ChainSeat & { seatId: number }>(
          `SELECT DISTINCT "me"."id" AS "seatId", "other"."agentId", "a"."name", "a"."description"
           FROM "orgSeats" AS "me"
           JOIN "orgLines" AS "l" ON "l"."kind" = 'consult'
             AND ("l"."fromSeatId" = "me"."id" OR "l"."toSeatId" = "me"."id")
           JOIN "orgSeats" AS "other" ON "other"."id" =
             CASE WHEN "l"."fromSeatId" = "me"."id" THEN "l"."toSeatId" ELSE "l"."fromSeatId" END
           JOIN "agents" AS "a" ON "a"."id" = "other"."agentId"
           WHERE "me"."id" IN (:seatIds) AND "me"."userId" = :userId
           ORDER BY "a"."name", "other"."agentId"`,
          { replacements: { userId, seatIds: aboveSeatIds }, type: QueryTypes.SELECT },
        );
  return new Map(
    agentIds.map((agentId) => [agentId, chainOf(chainRows.get(agentId) ?? [], partners)]),
  );
};

export const chainOfCommand = async (userId: number, agentId: number): Promise<ChainOfCommand> => {
  const chain = (await chainsOfCommand(userId, [agentId])).get(agentId);
  if (chain === undefined) throw new Error(`No chain of command was read for agent ${agentId}`);
  return chain;
};

interface AgentGrantRow {
  exists: boolean;
  attached: Array<HubToolName>;
  boardScope: BoardScope;
  boardAdmin: boolean;
  verifier: boolean;
  // the tool list holds Edit, Write or Bash (the git kit's condition; Claude.ts codingAgentHubTools)
  codes: boolean;
}

// Each agent's own stored row as grants read it: the attach-granted hub tools its tool list names,
// its boardScope and its boardAdmin; no tools, 'reach' and no board admin for another user's agent
// or one that does not exist, which `exists` says.
const agentGrantRowsOf = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, AgentGrantRow>> => {
  const rows = await sequelize.query<{
    id: number;
    tools: Array<string>;
    boardScope: BoardScope;
    boardAdmin: boolean;
    verifierLens: string | null;
  }>(
    `SELECT "id", "tools", "boardScope", "boardAdmin", "verifierLens" FROM "agents" WHERE "id" IN (:agentIds) AND "userId" = :userId`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  return new Map(
    agentIds.map((agentId) => {
      const row = rowOf.get(agentId);
      return [
        agentId,
        {
          exists: row !== undefined,
          attached: (row?.tools ?? []).filter(
            (name): name is HubToolName => isHubTool(name) && isAttachedHubTool(name),
          ),
          boardScope: row?.boardScope ?? 'reach',
          boardAdmin: row?.boardAdmin ?? false,
          verifier: (row?.verifierLens ?? null) !== null,
          codes: holdsCodingTool(row?.tools ?? []),
        },
      ];
    }),
  );
};

// The statuses each agent holds a boardGrants row on; none for another user's agent.
const boardGrantsOf = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, Array<TaskStatus>>> => {
  const rows = await sequelize.query<{ agentId: number; status: TaskStatus }>(
    `SELECT "agentId", "status" FROM "boardGrants" WHERE "agentId" IN (:agentIds) AND "userId" = :userId`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  const statuses = new Map<number, Array<TaskStatus>>();
  for (const { agentId, status } of rows) {
    statuses.set(agentId, [...(statuses.get(agentId) ?? []), status]);
  }
  return statuses;
};

/*
 * The hub tools the agent is granted, in hubTools order, from three sources. Its seat's own direct
 * lines grant by the shared rule (shared/utils/orgChart.ts toolsGrantedByLines, which the Inbox's
 * account of an org change reads too): the tools of a dispatcher (dispatch_agent, list_agents,
 * wait_for_agents, agent_status, pause_agent, stop_agent, kill_agent, resume_agent, answer_agent) for a seat
 * with delegate lines out, ask_agent for one with a delegate line in, consult_agent for one with a
 * consult line at either end, and the union for a seat with several; none for no seat, or a seat
 * with no lines.
 * The agent's own tool list grants the attach-granted tools it names (attachedHubTools: view_org,
 * the library read and write tools and the board tools), seat or no seat; any other hub tool named
 * there grants nothing. Every agent that exists has the always-on tools (alwaysOnHubTools:
 * share_image), whatever its tool list and lines say. An agent whose tool list holds Edit, Write or
 * Bash also has the git kit (codingAgentHubTools), and no other agent has it without ticking it.
 * An agent whose tool list names ci_runs or pr_checks also has ci_logs, watch_run and wait_for_run, so one that reads CI can read a job's log and follow a run.
 * An agent whose tool list names pr_read or pr_checks also has pr_proof, so one that reads a pull request can read its front-end proof.
 * An agent holding any library write or delete tool (libraryWriteHubTools) also has the tools that
 * list, read and withdraw its own change requests (libraryChangeHubTools), and no other agent does.
 * Its board settings grant the board tools they need (shared/validation/Board.ts boardHeldTools):
 * read_board, read_task and move_task for an agent with any boardGrants row, read_board and
 * read_task for boardScope 'all', read_board, read_task and update_task for a board admin
 * (boardAdmin). A board setting only adds: a tool the tool list names stays
 * granted whatever the settings say.
 * The user's SSH access for the agent (hostAccess/sshAccess.ts) grants the ssh tool while it is live,
 * and nothing else does: the tool list cannot name it (Agent.ts AgentToolsSchema).
 * A session that receives at least one runbook (by a role, by hand or from its project) is also
 * granted read_runbook, so the runbook names in its prompt can be opened: this depends on the
 * session's project, which is why grantedHubTools takes it (null for an agent outside a session).
 * Its verifierLens grants submit_verdict (board/verify.ts), which only a session launched to verify
 * a card can use on that card. The read-only tools a verifier checks claims with (read_task, pr_checks,
 * ci_logs) are no per-agent grant: only the verifier session itself is served them
 * (sessions/hubGrant.ts verifierSessionGranted), so the lens widens none of the agent's other sessions.
 * Reach is still checked on every call (above, and the attach-granted tools' own check,
 * sessions/hubGrant.ts), so a grant fixed at a session's start never reaches past what the chart,
 * the agent's tool list and its board settings allow now.
 */
interface SeatLines {
  seatId: number | null;
  lines: Array<{ fromSeatId: number; toSeatId: number; kind: OrgLineKind }>;
}

// Each agent's seat and every line at either end of it; no rows when it has no seat.
const seatLinesOf = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, SeatLines>> => {
  const rows = await sequelize.query<{
    agentId: number;
    seatId: number;
    fromSeatId: number | null;
    toSeatId: number | null;
    kind: OrgLineKind | null;
  }>(
    `SELECT "s"."agentId", "s"."id" AS "seatId", "l"."fromSeatId", "l"."toSeatId", "l"."kind"
     FROM "orgSeats" AS "s"
     LEFT JOIN "orgLines" AS "l" ON "l"."fromSeatId" = "s"."id" OR "l"."toSeatId" = "s"."id"
     WHERE "s"."agentId" IN (:agentIds) AND "s"."userId" = :userId`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  const seatRows = new Map<number, typeof rows>();
  for (const row of rows) seatRows.set(row.agentId, [...(seatRows.get(row.agentId) ?? []), row]);
  return new Map(
    agentIds.map((agentId) => {
      const own = seatRows.get(agentId) ?? [];
      return [
        agentId,
        {
          seatId: own[0]?.seatId ?? null,
          lines: own.flatMap(({ fromSeatId, toSeatId, kind }) =>
            fromSeatId === null || toSeatId === null || kind === null
              ? []
              : [{ fromSeatId, toSeatId, kind }],
          ),
        },
      ];
    }),
  );
};

const grantedFrom = ({
  seat: { seatId, lines },
  grantRow: { exists, attached, boardScope, boardAdmin, verifier, codes },
  grants,
  sshTools,
  askTools,
  getsRunbook,
}: {
  seat: SeatLines;
  grantRow: AgentGrantRow;
  grants: Array<TaskStatus>;
  sshTools: Array<SshAccessHubToolName>;
  askTools: Array<SshRequestHubToolName>;
  getsRunbook: boolean;
}): Array<HubToolName> => {
  const filesLibraryChanges = attached.some((name) =>
    (libraryWriteHubTools as ReadonlyArray<string>).includes(name),
  );
  const granted = new Set<HubToolName>([
    ...(seatId === null ? [] : toolsGrantedByLines(lines, seatId)),
    ...attached,
    ...(holdsCiReadTool(attached) ? derivedCiHubTools : []),
    ...(holdsPrReadTool(attached) ? derivedProofHubTools : []),
    ...(filesLibraryChanges ? libraryChangeHubTools : []),
    ...(exists ? alwaysOnHubTools : []),
    ...(codes ? codingAgentHubTools : []),
    ...boardHeldTools({ boardScope, grants, boardAdmin }).map(({ tool }) => tool),
    ...(verifier ? (['mcp__hub__submit_verdict'] as const) : []),
    ...sshTools,
    ...askTools,
    ...(exists && getsRunbook ? (['mcp__hub__read_runbook'] as const) : []),
  ]);
  return hubTools.filter((name) => granted.has(name));
};

const readFor = <Read>(reads: Map<number, Read>, agentId: number): Read => {
  const read = reads.get(agentId);
  if (read === undefined) throw new Error(`Nothing was read for agent ${agentId}`);
  return read;
};

// The hub tools each of these agents is granted, as grantedHubTools answers for one: the same
// grants read in a fixed number of queries however many agents there are.
export const grantedHubToolsFor = async (
  userId: number,
  agentIds: Array<number>,
  projectId: number | null,
): Promise<Map<number, Array<HubToolName>>> => {
  if (agentIds.length === 0) return new Map();
  const [seats, grantRows, grants, sshTools, askTools, getsRunbook] = await Promise.all([
    seatLinesOf(userId, agentIds),
    agentGrantRowsOf(userId, agentIds),
    boardGrantsOf(userId, agentIds),
    sshToolsForAgents(userId, agentIds),
    sshRequestToolsForAgents(userId, agentIds),
    receivesRunbookFor(userId, agentIds, projectId),
  ]);
  return new Map(
    agentIds.map((agentId) => [
      agentId,
      grantedFrom({
        seat: readFor(seats, agentId),
        grantRow: readFor(grantRows, agentId),
        grants: grants.get(agentId) ?? [],
        sshTools: readFor(sshTools, agentId),
        askTools: readFor(askTools, agentId),
        getsRunbook: readFor(getsRunbook, agentId),
      }),
    ]),
  );
};

export const grantedHubTools = async (
  userId: number,
  agentId: number,
  projectId: number | null,
): Promise<Array<HubToolName>> =>
  readFor(await grantedHubToolsFor(userId, [agentId], projectId), agentId);

// A session the caller may address, with its seat and the session's mode.
export type AddressedTarget = DelegateTarget & {
  mode: SessionMode;
  // the session's context has crossed the hub's limit (sessions.contextNudgedAt is set)
  contextNudged: boolean;
  // the session's agent has a delegate line to another seat in the chart: it leads, so it is not a
  // worker for the context limit refusal (sessions/contextLimit.ts)
  leadsAgents: boolean;
};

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
    `SELECT "t"."agentId", "a"."name", "a"."description", "to"."maxRunning", "l"."backBrief", "l"."closingChecklist", "t"."mode",
       "t"."contextNudgedAt" IS NOT NULL AS "contextNudged",
       EXISTS (SELECT 1 FROM "orgLines" AS "own" WHERE "own"."fromSeatId" = "to"."id" AND "own"."kind" = 'delegate') AS "leadsAgents"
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

/*
 * The hub verifier session the caller's own session leads: a child of the caller's session that the
 * hub launched for a card (a taskVerifications row), with no org line needed, since the hub put it
 * under the caller and no seat line ever pointed at the verifier's agent. Its seat cap is its
 * agent's, none when that agent has no seat. null for any other session. Read by the holds and the
 * kill only (sessions/hubOps.ts mayControl), never to send a message.
 */
export const hubVerifierTarget = async (
  caller: { userId: number; sessionId: string },
  targetId: string,
): Promise<AddressedTarget | null> => {
  const [row] = await sequelize.query<AddressedTarget>(
    `SELECT "t"."agentId", "a"."name", "a"."description", "s"."maxRunning", false AS "backBrief",
       false AS "closingChecklist", "t"."mode", "t"."contextNudgedAt" IS NOT NULL AS "contextNudged",
       false AS "leadsAgents"
     FROM "sessions" AS "t"
     JOIN "agents" AS "a" ON "a"."id" = "t"."agentId"
     LEFT JOIN "orgSeats" AS "s" ON "s"."agentId" = "t"."agentId" AND "s"."userId" = "t"."userId"
     WHERE "t"."id" = :targetId AND "t"."userId" = :userId AND "t"."parentSessionId" = :callerId
       AND EXISTS (
         SELECT 1 FROM "taskVerifications" AS "tv"
         WHERE "tv"."sessionId" = "t"."id" AND "tv"."userId" = "t"."userId")
     LIMIT 1`,
    {
      replacements: { userId: caller.userId, callerId: caller.sessionId, targetId },
      type: QueryTypes.SELECT,
    },
  );
  return row ?? null;
};

// What a run of a definition is held to: its name and its seat's cap on running sessions.
export type SeatCap = Pick<DelegateTarget, 'agentId' | 'name' | 'maxRunning'>;

/*
 * The seat caps of the user's agents, by agent id: the cap of the agent's seat in the chart, null
 * (no cap) for an agent with no seat. An agent that is not the user's, or does not exist, is left
 * out. One query however many ids.
 */
export const seatCapsOf = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
): Promise<Map<number, SeatCap>> => {
  if (agentIds.length === 0) return new Map();
  const rows = await sequelize.query<SeatCap>(
    `SELECT "a"."id" AS "agentId", "a"."name", "s"."maxRunning"
     FROM "agents" AS "a"
     LEFT JOIN "orgSeats" AS "s" ON "s"."agentId" = "a"."id" AND "s"."userId" = "a"."userId"
     WHERE "a"."userId" = :userId AND "a"."id" IN (:agentIds)`,
    { replacements: { userId, agentIds: [...agentIds] }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.agentId, row]));
};
