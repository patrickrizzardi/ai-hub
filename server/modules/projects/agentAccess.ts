import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type { AgentGroupProject } from '../../../shared/validation/Agent';

/*
 * The one definition of "agent X may use project P": X's own links (agentProjects, written through
 * the agent's projectIds) together with the projects linked to the org group of X's seat
 * (orgGroupProjects, migration 149). A seat is in at most one group and an agent has at most one
 * seat, so a project reaches an agent through at most one group. The link rows carry the user id and
 * their composite foreign keys keep the agent, group and project of one link to one user, so every
 * row this yields has an agent and a project of that user.
 *
 * Every server check or list of an agent's projects reads through here: SQL that needs the rows
 * uses AGENT_PROJECT_ACCESS, code that has an agent's view uses effectiveProjectIds. Nothing else
 * reads agentProjects or orgGroupProjects for access, so a new way to reach a project changes this
 * file only. A session already running is not re-checked by this: it keeps the project it was
 * started in, and only a check made after a change sees the change.
 */

// A SELECT of (agentId, projectId, userId), to put in a FROM or JOIN as `(${AGENT_PROJECT_ACCESS})`.
// UNION drops the row of a project that reaches the agent both ways.
export const AGENT_PROJECT_ACCESS = `
  SELECT "agentId", "projectId", "userId" FROM "agentProjects"
  UNION
  SELECT "seat"."agentId", "link"."projectId", "link"."userId"
    FROM "orgGroupProjects" AS "link"
    JOIN "orgSeats" AS "seat"
      ON "seat"."groupId" = "link"."groupId" AND "seat"."userId" = "link"."userId"`;

const inTransaction = (transaction?: Transaction): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

// Whether the user's agent may use the user's project. O(1) indexed lookups.
export const agentMayUseProject = async (
  userId: number,
  agentId: number,
  projectId: number,
  transaction?: Transaction,
): Promise<boolean> => {
  const rows = await sequelize.query(
    `SELECT 1 FROM (${AGENT_PROJECT_ACCESS}) AS "access"
     WHERE "access"."userId" = :userId AND "access"."agentId" = :agentId
       AND "access"."projectId" = :projectId`,
    {
      replacements: { userId, agentId, projectId },
      type: QueryTypes.SELECT,
      ...inTransaction(transaction),
    },
  );
  return rows.length > 0;
};

// The projects each of the user's agents may use, ascending; an agent with none has an empty list.
// One query however many agents.
export const agentsProjectIds = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
  transaction?: Transaction,
): Promise<Map<number, Array<number>>> => {
  const byAgent = new Map<number, Array<number>>(agentIds.map((id) => [id, []]));
  if (agentIds.length === 0) return byAgent;
  const rows = await sequelize.query<{ agentId: number; projectId: number }>(
    `SELECT "access"."agentId", "access"."projectId" FROM (${AGENT_PROJECT_ACCESS}) AS "access"
     WHERE "access"."userId" = :userId AND "access"."agentId" IN (:agentIds)
     ORDER BY "access"."agentId", "access"."projectId"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT, ...inTransaction(transaction) },
  );
  for (const { agentId, projectId } of rows) byAgent.get(agentId)?.push(projectId);
  return byAgent;
};

// The projects the user's agent may use, ascending.
export const agentProjectIds = async (
  userId: number,
  agentId: number,
  transaction?: Transaction,
): Promise<Array<number>> =>
  (await agentsProjectIds(userId, [agentId], transaction)).get(agentId) ?? [];

// The ids of the user's agents that may use the project, ascending.
export const projectAgentIds = async (
  userId: number,
  projectId: number,
  transaction?: Transaction,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ agentId: number }>(
    `SELECT "access"."agentId" FROM (${AGENT_PROJECT_ACCESS}) AS "access"
     WHERE "access"."userId" = :userId AND "access"."projectId" = :projectId
     ORDER BY "access"."agentId"`,
    { replacements: { userId, projectId }, type: QueryTypes.SELECT, ...inTransaction(transaction) },
  );
  return rows.map(({ agentId }) => agentId);
};

// What an agent's view needs of the group side: for each agent, the projects its seat's group is
// linked to, by project id. An agent with no seat, or a seat in no group or a group with no
// project, has none. One query however many agents.
export const groupProjectsByAgent = async (
  agentIds: ReadonlyArray<number>,
  transaction?: Transaction,
): Promise<Map<number, Array<AgentGroupProject>>> => {
  const byAgent = new Map<number, Array<AgentGroupProject>>();
  if (agentIds.length === 0) return byAgent;
  const rows = await sequelize.query<{
    agentId: number;
    projectId: number;
    groupId: number;
    groupName: string;
  }>(
    `SELECT "seat"."agentId", "link"."projectId", "grp"."id" AS "groupId", "grp"."name" AS "groupName"
     FROM "orgSeats" AS "seat"
     JOIN "orgGroups" AS "grp" ON "grp"."id" = "seat"."groupId" AND "grp"."userId" = "seat"."userId"
     JOIN "orgGroupProjects" AS "link"
       ON "link"."groupId" = "grp"."id" AND "link"."userId" = "grp"."userId"
     WHERE "seat"."agentId" IN (:agentIds)
     ORDER BY "seat"."agentId", "link"."projectId"`,
    { replacements: { agentIds }, type: QueryTypes.SELECT, ...inTransaction(transaction) },
  );
  for (const row of rows) {
    byAgent.set(row.agentId, [
      ...(byAgent.get(row.agentId) ?? []),
      { projectId: row.projectId, groupId: row.groupId, groupName: row.groupName },
    ]);
  }
  return byAgent;
};

// bigint columns arrive as numbers (database/models/index.ts parses int8).

// An agent's projects from its view: attached by hand or through its group, ascending. The view's
// two lists are read by groupProjectsByAgent and the agent's own links in the same transaction.
export const effectiveProjectIds = (agent: {
  projectIds: ReadonlyArray<number>;
  groupProjects: ReadonlyArray<{ projectId: number }>;
}): Array<number> =>
  [
    ...new Set([...agent.projectIds, ...agent.groupProjects.map(({ projectId }) => projectId)]),
  ].sort((a, b) => a - b);
