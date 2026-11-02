import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, ProjectMove } from './contract';

/*
 * change_project: moves the calling session, and only it, to another project attached to its agent,
 * or to no project (a scratch folder), for its next message (sessions/hubProject.ts). The turn that
 * calls it keeps the folder it started in: a run is confined to one folder chosen when it starts
 * (claude/confine.ts), and the session row it moves is read again at the start of every turn
 * (sessions/dispatch.ts). Granted by attaching it to the agent (shared/validation/Claude.ts
 * attachedHubTools), so only the agents the owner ticks it on can move; every other agent stays in
 * the project it started in. The answer arrives at once.
 */

export const CHANGE_PROJECT_DESCRIPTION =
  "Move this session to another project, or to no project, so your work from your next message on happens in that project's folder. It moves only your own session, never another agent's, and only to a project that is attached to you and ready (a clone still running or failed, or a missing folder, is refused); list_agents shows the projects each agent is attached to, yours included, and a refusal lists yours. It cannot add or remove a project from an agent: that is the owner's, on the agent's page. It answers at once, and the move does not apply to the run you are in: this run keeps working in the folder it started in, so finish what you are doing there and end your turn. Your next message, from the owner or from another agent, starts in the new folder, which is empty if it is the no-project scratch folder, whose files are removed when each run ends, so nothing written there persists. Moving to the project you are already in changes nothing and says so. Agents that hand work to each other through files must be in the same project.";

const inputSchema = {
  projectId: z
    .number()
    .int()
    .positive()
    .nullable()
    .describe(
      'The project to work in, one attached to you and ready (list_agents shows yours); null moves you to no project, a scratch folder emptied after every run. Required: leaving it out is refused, so a slip never moves you.',
    ),
};

const SCRATCH = 'no project (an empty scratch folder that is emptied after every run)';

const outcomeText = ({ state, project }: ProjectMove): string => {
  const where =
    project === null ? SCRATCH : `the project ${project.name} (projectId ${project.projectId})`;
  if (state === 'unchanged') return `You are already in ${where}; nothing changed.`;
  const folder = project === null ? 'the empty scratch folder' : "the project's folder";
  return `Your session now belongs to ${where}. This run keeps working in the folder it started in: finish what you are doing here and end your turn. Your next message starts in ${folder}.`;
};

export const changeProjectTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('change_project', CHANGE_PROJECT_DESCRIPTION, inputSchema, async ({ projectId }) => {
    try {
      return toolText(outcomeText(await ops.changeProject(projectId)));
    } catch (error) {
      return failure('Move refused', error);
    }
  });
