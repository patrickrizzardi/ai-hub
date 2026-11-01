import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { OrgLineKind } from '../../../shared/validation/Org';
import { lineContextBlocks } from '../claude/context/lineContext';
import { HubToolError } from '../claude/tools/contract';
import type {
  HubCaller,
  HubOps,
  OrgAgentEntry,
  OrgChartEntry,
  OrgSeatEntry,
} from '../claude/tools/contract';
import { consultReach, delegateReach, delegatorReach, grantedHubTools } from '../org/reach';
import type { DelegateTarget } from '../org/reach';

/*
 * The hub operations behind view_org (claude/tools/viewOrg.ts), bound to the calling session's user
 * and agent, and reading that user's chart only. The tool is granted by attaching it to the agent
 * (org/reach.ts grantedHubTools), and every call checks the grant again, so taking it off the agent
 * refuses the next call of a session already running, as a removed line does for the line tools.
 *
 * One agent's place is read by the functions a session start uses: delegateReach, delegatorReach
 * and consultReach for whom it reaches, grantedHubTools for its hub tools, and lineContextBlocks
 * (the blocks buildLineContext stores on a new session) for the text, so what view_org shows is
 * what a session of that agent started now gets. An agent that is not the caller's user's answers
 * the same as one that does not exist.
 */

const notFound = (agentId: number): HubToolError =>
  new HubToolError(`No such agent: ${agentId}. Call view_org with no agentId to see the agents.`);

// Refuses once the agent no longer has the tool, whatever its session started with.
const stillGranted = async ({
  userId,
  agentId,
}: {
  userId: number;
  agentId: number;
}): Promise<void> => {
  if (!(await grantedHubTools(userId, agentId)).includes('mcp__hub__view_org')) {
    throw new HubToolError(
      'view_org is no longer attached to your agent, so it shows nothing. The owner can attach it again on your Tools tab.',
    );
  }
};

interface LineRow {
  kind: OrgLineKind;
  backBrief: boolean;
  closingChecklist: boolean;
  maxRunning: number | null;
  fromId: number;
  fromName: string;
  toId: number;
  toName: string;
}

const chartOf = async (userId: number): Promise<OrgChartEntry> => {
  const [seats, lines, reportsToOwner] = await Promise.all([
    sequelize.query<OrgSeatEntry>(
      `SELECT "s"."agentId", "a"."name", "a"."description"
       FROM "orgSeats" AS "s"
       JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
       WHERE "s"."userId" = :userId
       ORDER BY "a"."name", "s"."agentId"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    ),
    sequelize.query<LineRow>(
      `SELECT "l"."kind", "l"."backBrief", "l"."closingChecklist", "t"."maxRunning",
         "f"."agentId" AS "fromId", "fa"."name" AS "fromName",
         "t"."agentId" AS "toId", "ta"."name" AS "toName"
       FROM "orgLines" AS "l"
       JOIN "orgSeats" AS "f" ON "f"."id" = "l"."fromSeatId" AND "f"."userId" = "l"."userId"
       JOIN "orgSeats" AS "t" ON "t"."id" = "l"."toSeatId" AND "t"."userId" = "l"."userId"
       JOIN "agents" AS "fa" ON "fa"."id" = "f"."agentId"
       JOIN "agents" AS "ta" ON "ta"."id" = "t"."agentId"
       WHERE "l"."userId" = :userId
       ORDER BY "fa"."name", "f"."agentId", "ta"."name", "t"."agentId", "l"."kind"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    ),
    sequelize.query<OrgSeatEntry>(
      `SELECT "s"."agentId", "a"."name", "a"."description"
       FROM "orgOwnerLines" AS "o"
       JOIN "orgSeats" AS "s" ON "s"."id" = "o"."seatId" AND "s"."userId" = "o"."userId"
       JOIN "agents" AS "a" ON "a"."id" = "s"."agentId"
       WHERE "o"."userId" = :userId
       ORDER BY "a"."name", "s"."agentId"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    ),
  ]);
  return {
    seats,
    lines: lines.map(({ kind, backBrief, closingChecklist, maxRunning, ...ends }) => ({
      kind,
      from: { agentId: ends.fromId, name: ends.fromName },
      to: { agentId: ends.toId, name: ends.toName },
      backBrief,
      closingChecklist,
      maxRunning,
    })),
    reportsToOwner,
  };
};

const seatsOf = (targets: Array<DelegateTarget>): Array<OrgSeatEntry> =>
  targets.map(({ agentId, name, description }) => ({ agentId, name, description }));

const agentOf = async (userId: number, agentId: number): Promise<OrgAgentEntry> => {
  const [agent] = await sequelize.query<OrgSeatEntry>(
    `SELECT "id" AS "agentId", "name", "description" FROM "agents"
     WHERE "id" = :agentId AND "userId" = :userId`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  if (agent === undefined) throw notFound(agentId);
  const [down, up, consult, granted, blocks] = await Promise.all([
    delegateReach(userId, agentId),
    delegatorReach(userId, agentId),
    consultReach(userId, agentId),
    grantedHubTools(userId, agentId),
    lineContextBlocks({ id: agentId, userId }),
  ]);
  return {
    ...agent,
    seated: down.seated,
    dispatchedBy: seatsOf(up.targets),
    dispatches: seatsOf(down.targets),
    consults: seatsOf(consult.targets),
    granted,
    lineContext: blocks.map(({ title, text }) => ({ title, text })),
  };
};

export const orgOps = (
  caller: HubCaller & { agentId: number },
): Pick<HubOps, 'orgChart' | 'orgAgent'> => ({
  orgChart: async () => {
    await stillGranted(caller);
    return chartOf(caller.userId);
  },
  orgAgent: async (agentId) => {
    await stillGranted(caller);
    return agentOf(caller.userId, agentId);
  },
});
