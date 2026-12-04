import { useAgents, useProjects } from '../../library/api/queries';
import type { InboxNames } from '../logic/search';

/** The agent and project names the Inbox rows show, read from the Library; an id that is gone reads as "agent 4". */
export const useInboxNames = (): InboxNames => {
  const agents = useAgents().data;
  const projects = useProjects().data;
  return {
    agentName: (agentId) => agents?.find((one) => one.id === agentId)?.name ?? `agent ${agentId}`,
    projectName: (projectId) =>
      projectId === null
        ? 'no project'
        : (projects?.find((one) => one.id === projectId)?.name ?? `project ${projectId}`),
  };
};
