import Agent from '../../database/models/Agent';
import type {
  OrgGroupAssignAnswer,
  OrgGroupDeleteAnswer,
  OrgGroupProjectsAnswer,
  OrgSeatDeleteAnswer,
} from '../../../shared/validation/Org';
import type { AgentListView } from '../../../shared/validation/Agent';
import { withStatus } from '../library/agentStatus';
import { viewsOf } from '../library/agents';
import { assignSeatsToGroup, deleteGroup } from './groups';
import { deleteSeat } from './org';
import { setGroupProjects } from './groupProjects';

/*
 * The answers of the group writes that change what agents may use (shared/validation/Org.ts): each
 * write's own result plus the full rows of the agents whose projects it changed, so a client swaps
 * them in with no refetch. The write commits first and the rows are read after it, in the state the
 * caller's own write left.
 */

const changedAgents = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Array<AgentListView>> => {
  if (agentIds.length === 0) return [];
  const agents = await Agent.findAll({ where: { id: agentIds, userId }, order: [['id', 'ASC']] });
  return withStatus(userId, await viewsOf(agents));
};

export const putGroupProjects = async (
  userId: number,
  input: unknown,
): Promise<OrgGroupProjectsAnswer> => {
  const { groups, changedAgentIds } = await setGroupProjects(userId, input);
  return { groups, agents: await changedAgents(userId, changedAgentIds) };
};

export const postGroupAssign = async (
  userId: number,
  input: unknown,
): Promise<OrgGroupAssignAnswer> => {
  const { seats, changedAgentIds } = await assignSeatsToGroup(userId, input);
  return { seats, agents: await changedAgents(userId, changedAgentIds) };
};

export const removeGroup = async (userId: number, id: number): Promise<OrgGroupDeleteAnswer> => {
  const { changedAgentIds } = await deleteGroup(userId, id);
  return { agents: await changedAgents(userId, changedAgentIds) };
};

export const removeSeat = async (userId: number, id: number): Promise<OrgSeatDeleteAnswer> => {
  const { changedAgentIds } = await deleteSeat(userId, id);
  return { agents: await changedAgents(userId, changedAgentIds) };
};
