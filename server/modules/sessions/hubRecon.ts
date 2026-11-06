import AgentProject from '../../database/models/AgentProject';
import Project from '../../database/models/Project';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { recon } from '../recon/recon';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operation behind recon (claude/tools/recon.ts), bound to the calling session, its user and
 * its agent. The project is the session's own, read from its row on every call, unless the call
 * names one of the projects attached to the agent (the ones change_project lists). The read itself
 * is recon/recon.ts. The grant is checked again first (hubGrant.ts stillGranted).
 */
export const reconOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'recon'> => ({
  recon: async ({ projectId, requests }) => {
    await stillGranted(caller, 'mcp__hub__recon');
    const { userId, sessionId, agentId } = caller;
    const session = await ownedSession(userId, sessionId);
    const id = projectId ?? (session.noProject ? null : session.projectId);
    if (id === null) {
      throw new HubToolError(
        'You are in no project and named none: pass projectId, one of the projects attached to you (change_project with no argument lists them).',
      );
    }
    const attached =
      projectId === undefined ||
      (await AgentProject.findOne({ where: { agentId, projectId, userId } })) !== null;
    const project = attached ? await Project.findOne({ where: { id, userId } }) : null;
    if (project === null) {
      throw new HubToolError(
        `Project ${id} is not one of your projects. change_project with no argument lists the ones attached to you.`,
      );
    }
    return recon(project, requests);
  },
});
