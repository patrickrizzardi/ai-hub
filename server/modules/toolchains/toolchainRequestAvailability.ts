import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { ToolchainRequestSetting } from '../../../shared/validation/Toolchains';
import { LibraryError } from '../library/errors';

/*
 * Whether an agent may ask for a toolchain (shared/validation/Toolchains.ts has the setting and its
 * routes; migration 135 the table of the owner's opt-outs). Every agent may, by default, except one
 * the owner switched asking off for (a row in toolchainRequestOptOuts, owner-only: nothing an agent
 * or its save writes). Read again on every call of the tool, so a switch turned off stops the next
 * call at once. These functions throw on a database error and a LibraryError 'notFound' for an agent
 * that is not the user's.
 */

interface StandingRow {
  agentExists: boolean;
  optedOutAt: Date | null;
}

export interface RequestStanding {
  agentExists: boolean;
  optedOutAt: Date | null;
}

// O(1): one query over two indexed lookups.
export const requestStanding = async (
  userId: number,
  agentId: number,
): Promise<RequestStanding> => {
  const [row] = await sequelize.query<StandingRow>(
    `SELECT EXISTS (SELECT 1 FROM "agents" WHERE "id" = $2 AND "userId" = $1) AS "agentExists",
            (SELECT "createdAt" FROM "toolchainRequestOptOuts" WHERE "agentId" = $2 AND "userId" = $1) AS "optedOutAt"`,
    { bind: [userId, agentId], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('The toolchain request standing query returned no row');
  return { agentExists: row.agentExists, optedOutAt: row.optedOutAt ?? null };
};

// Why the agent may not ask now, in words for the agent that reads it, or null when it may.
export const requestRefusalText = (standing: RequestStanding): string | null => {
  if (!standing.agentExists) return 'The agent no longer exists.';
  return standing.optedOutAt === null
    ? null
    : 'The owner switched off asking for toolchains for this agent.';
};

const noSuchAgent = (): LibraryError => new LibraryError('No such agent', 'notFound');

const settingOf = (
  agentId: number,
  standing: RequestStanding,
  withdrawnRequestIds: Array<number>,
): ToolchainRequestSetting => ({
  agentId,
  canAsk: standing.optedOutAt === null,
  optedOutAt: standing.optedOutAt === null ? null : standing.optedOutAt.toISOString(),
  withdrawnRequestIds,
});

// The owner's setting for one of their agents; another user's agent is 'notFound'.
export const readRequestSetting = async (
  userId: number,
  agentId: number,
): Promise<ToolchainRequestSetting> => {
  const standing = await requestStanding(userId, agentId);
  if (!standing.agentExists) throw noSuchAgent();
  return settingOf(agentId, standing, []);
};

/*
 * Switches asking on or off for the agent. Off adds the opt-out row (kept as it is when it is there
 * already), on removes it. Answers the setting as it now stands with no withdrawn ids: the caller
 * that withdrew the waiting requests (sessions/toolchainRequestSetting.ts) adds them.
 */
export const writeRequestSetting = async (
  userId: number,
  agentId: number,
  canAsk: boolean,
): Promise<ToolchainRequestSetting> => {
  if (!(await requestStanding(userId, agentId)).agentExists) throw noSuchAgent();
  await (canAsk
    ? sequelize.query(
        `DELETE FROM "toolchainRequestOptOuts" WHERE "agentId" = $1 AND "userId" = $2`,
        { bind: [agentId, userId] },
      )
    : sequelize.query(
        `INSERT INTO "toolchainRequestOptOuts" ("agentId", "userId") VALUES ($1, $2)
           ON CONFLICT ("agentId") DO NOTHING`,
        { bind: [agentId, userId] },
      ));
  return settingOf(agentId, await requestStanding(userId, agentId), []);
};
