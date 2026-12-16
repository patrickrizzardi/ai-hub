import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { sshRequestHubTools } from '../../../shared/validation/Claude';
import type { SshRequestHubToolName } from '../../../shared/validation/Claude';
import type {
  SshRequestSetting,
  SshRequestUnavailableReason,
} from '../../../shared/validation/SshAccess';
import { attempt, HostAccessError } from './errors';
import type { HostAccessResult } from './errors';

/*
 * Whether an agent may ask for SSH access (shared/validation/SshAccess.ts has the setting and its
 * routes; migration 106 the table of the owner's opt-outs). Every agent may, by default, except:
 *  - the owner switched "Can ask for SSH access" off for it (a row in sshRequestOptOuts, owner-only:
 *    nothing an agent or its save writes);
 *  - the user's SSH switch is off (sshSwitch.ts), or the user has no server, so there is nothing to
 *    ask for access to.
 * One query answers it all, read again on every call of the tool and on every approval, so a switch
 * turned off stops the next call at once. Functions here that answer a request answer a
 * HostAccessResult; requestStanding and sshRequestToolsFor are read by code that already throws on a
 * database error (org/reach.ts, the tool's op) and so throw.
 */

export interface RequestStanding {
  // the agent is one of the user's
  agentExists: boolean;
  optedOut: boolean;
  optedOutAt: Date | null;
  // why no agent of the user may ask, or null
  unavailable: SshRequestUnavailableReason | null;
}

interface StandingRow {
  agentExists: boolean;
  optedOutAt: Date | null;
  sshEnabled: boolean;
  hasServers: boolean;
}

// Each agent's standing, from one query over indexed lookups however many agents are asked.
export const requestStandings = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, RequestStanding>> => {
  const rows = await sequelize.query<StandingRow & { agentId: number }>(
    `SELECT "asked"."agentId",
            EXISTS (SELECT 1 FROM "agents" WHERE "id" = "asked"."agentId" AND "userId" = $1) AS "agentExists",
            (SELECT "createdAt" FROM "sshRequestOptOuts" WHERE "agentId" = "asked"."agentId" AND "userId" = $1) AS "optedOutAt",
            COALESCE((SELECT "sshEnabled" FROM "serverSettings" WHERE "userId" = $1), false) AS "sshEnabled",
            EXISTS (SELECT 1 FROM "servers" WHERE "userId" = $1) AS "hasServers"
     FROM unnest($2::bigint[]) AS "asked"("agentId")`,
    { bind: [userId, agentIds], type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((row) => {
      const optedOutAt = row.optedOutAt ?? null;
      let unavailable: SshRequestUnavailableReason | null = null;
      if (!row.sshEnabled) unavailable = 'sshSwitchOff';
      else if (!row.hasServers) unavailable = 'noServers';
      return [
        row.agentId,
        { agentExists: row.agentExists, optedOut: optedOutAt !== null, optedOutAt, unavailable },
      ];
    }),
  );
};

export const requestStanding = async (
  userId: number,
  agentId: number,
): Promise<RequestStanding> => {
  const standing = (await requestStandings(userId, [agentId])).get(agentId);
  if (standing === undefined) throw new Error('The SSH request standing query returned no row');
  return standing;
};

// What an agent that may not ask is told, and what the owner reads when an approval is refused.
export const unavailableText = (reason: SshRequestUnavailableReason): string =>
  reason === 'sshSwitchOff'
    ? 'SSH is switched off for the user, so no server can be reached and there is no access to ask for. The user switches it on in Settings › Toolchains › SSH.'
    : 'The user has added no server, so there is nothing to ask for access to. The user adds one in Settings › Toolchains › SSH.';

/*
 * Why the agent may not ask now, in words for whoever reads it, or null when it may. 'agent' names
 * an agent that is gone; the owner's switch for the agent is the second.
 */
export const requestRefusalText = (standing: RequestStanding): string | null => {
  if (!standing.agentExists) return 'The agent no longer exists.';
  if (standing.optedOut) {
    return 'The owner switched off asking for SSH access for this agent on its Tools tab.';
  }
  return standing.unavailable === null ? null : unavailableText(standing.unavailable);
};

// The request tool, for an agent that may ask now; empty otherwise.
export const sshRequestToolsFor = async (
  userId: number,
  agentId: number,
): Promise<Array<SshRequestHubToolName>> =>
  requestRefusalText(await requestStanding(userId, agentId)) === null
    ? [...sshRequestHubTools]
    : [];

// What sshRequestToolsFor answers for each of these agents, from one query.
export const sshRequestToolsForAgents = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, Array<SshRequestHubToolName>>> => {
  const standings = await requestStandings(userId, agentIds);
  return new Map(
    agentIds.map((agentId) => {
      const standing = standings.get(agentId);
      if (standing === undefined) throw new Error('The SSH request standing query returned no row');
      return [agentId, requestRefusalText(standing) === null ? [...sshRequestHubTools] : []];
    }),
  );
};

const noSuchAgent = (): HostAccessError => new HostAccessError('No such agent', 'notFound');

const settingOf = (
  agentId: number,
  standing: RequestStanding,
  withdrawnRequestIds: Array<number>,
): SshRequestSetting => ({
  agentId,
  canAsk: !standing.optedOut,
  optedOutAt: standing.optedOutAt === null ? null : standing.optedOutAt.toISOString(),
  unavailable: standing.unavailable,
  withdrawnRequestIds,
});

// The owner's setting for one of their agents; another user's agent is 'notFound'.
export const readRequestSetting = async (
  userId: number,
  agentId: number,
): Promise<HostAccessResult<SshRequestSetting>> =>
  attempt(async () => {
    const standing = await requestStanding(userId, agentId);
    if (!standing.agentExists) throw noSuchAgent();
    return settingOf(agentId, standing, []);
  });

/*
 * Switches asking on or off for the agent. Off adds the opt-out row (kept as it is when it is there
 * already), on removes it. Answers the setting as it now stands with no withdrawn ids: the caller
 * that withdrew the waiting requests (sessions/sshAccessRequests.ts) adds them.
 */
export const writeRequestSetting = async (
  userId: number,
  agentId: number,
  canAsk: boolean,
): Promise<HostAccessResult<SshRequestSetting>> =>
  attempt(async () => {
    if (!(await requestStanding(userId, agentId)).agentExists) throw noSuchAgent();
    await (canAsk
      ? sequelize.query(`DELETE FROM "sshRequestOptOuts" WHERE "agentId" = $1 AND "userId" = $2`, {
          bind: [agentId, userId],
        })
      : sequelize.query(
          `INSERT INTO "sshRequestOptOuts" ("agentId", "userId") VALUES ($1, $2)
           ON CONFLICT ("agentId") DO NOTHING`,
          { bind: [agentId, userId] },
        ));
    return settingOf(agentId, await requestStanding(userId, agentId), []);
  });
