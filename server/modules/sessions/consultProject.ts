import AgentProject from '../../database/models/AgentProject';
import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller } from '../claude/tools/contract';

/*
 * The project a new consultant runs in (consult_agent, hubOps.ts): the asking session's own, when
 * the consultant's definition is attached to it, because a launch in a project needs that link
 * (projects/launch.ts). Otherwise null, and the consultant runs with no project, in a scratch folder
 * of its own like any no-project session (dispatch.ts). Nothing is ever attached on its behalf.
 *
 * An asker that was started with no project (noProject) gets a project-less consultant. An asker
 * whose project was deleted (an orphan: no project, not noProject) is refused.
 */
export const consultProject = async (
  { userId, sessionId }: HubCaller,
  consultantId: number,
): Promise<number | null> => {
  const asker = await Session.findOne({ where: { id: sessionId, userId } });
  if (asker === null || (asker.projectId === null && !asker.noProject)) {
    throw new HubToolError('your session has no project for a consultant to read.');
  }
  if (asker.projectId === null) return null;
  const link = await AgentProject.findOne({
    where: { agentId: consultantId, projectId: asker.projectId, userId },
  });
  return link === null ? null : asker.projectId;
};
