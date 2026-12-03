import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, ProjectMove, ProjectRef } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * change_project: moves the calling session, and only it, to another project attached to its agent,
 * or to no project (a scratch folder), for its next message (sessions/hubProject.ts). The turn that
 * calls it keeps the folder it started in: a run is confined to one folder chosen when it starts
 * (claude/confine.ts), and the session row it moves is read again at the start of every turn
 * (sessions/dispatch.ts). Granted by attaching it to the agent (shared/validation/Claude.ts
 * attachedHubTools), so only the agents the owner ticks it on can move; every other agent stays in
 * the project it started in. The answer arrives at once.
 *
 * Called with no projectId it moves nothing and lists where the session is and which projects it may
 * move to: an agent told to go to a project by name has only names, and no other tool it holds shows
 * it the ids (list_agents needs a seat in the org chart), so a call that needed an id to find the
 * ids would leave it unable to use the tool.
 */

export const CHANGE_PROJECT_DESCRIPTION =
  "Move this session to another project, or to no project, so your work from your next message on happens in that project's shared folder. A project's shared folder is read-only to every agent, its files and its git alike: you can read it, and to change any file there you create a worktree after the move (worktree_create). Call it with no projectId first to see where you are and which projects you can move to, with their ids; nothing moves then. It moves only your own session, never another agent's, and only to a project that is attached to you and ready (attached by hand on your agent page, or linked to the org group your seat is in; a clone still running or failed, or a missing folder, is refused, and the refusal lists yours). It cannot add or remove a project from an agent or an org group: that is the owner's, on the agent's page or the org chart. It answers at once, and the move does not apply to the run you are in: this run keeps working in the folder it started in, so finish what you are doing there and end your turn. Your next message, from the owner or from another agent, starts in the new folder, which is empty if it is the no-project scratch folder, whose files are removed when each run ends, so nothing written there persists. Moving to the project you are already in changes nothing and says so. A session with a git worktree (worktree_create) cannot move until the worktree is removed (worktree_remove). Agents that hand work to each other through files must be in the same project.";

const inputSchema = {
  projectId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      'The project to move to, one attached to you (by hand or through your org group) and ready; null moves you to no project, a scratch folder emptied after every run; leave it out to move nothing and list where you are and the projects you can move to, with their ids',
    ),
};

const SCRATCH = 'no project (an empty scratch folder that is emptied after every run)';

const nameOf = ({ projectId, name }: ProjectRef): string =>
  `${escapePromptText(name)} (projectId ${projectId})`;

const whereText = (project: ProjectRef | null): string =>
  project === null ? SCRATCH : `the project ${nameOf(project)}`;

const outcomeText = (outcome: ProjectMove): string => {
  if (outcome.state === 'listed') {
    const { current, ready, notReady } = outcome;
    return [
      `You are in ${whereText(current)}.`,
      ready.length === 0
        ? 'You have no project you can move to; the owner attaches projects to you on your agent page.'
        : `Projects you can move to: ${ready.map(nameOf).join(', ')}. Call change_project with a projectId to move, or with null for no project.`,
      notReady.length === 0
        ? ''
        : `Attached but not ready to work in: ${notReady.map(nameOf).join(', ')}.`,
    ]
      .filter((line) => line !== '')
      .join(' ');
  }
  const where = whereText(outcome.project);
  if (outcome.state === 'unchanged') return `You are already in ${where}; nothing changed.`;
  const folder = outcome.project === null ? 'the empty scratch folder' : "the project's folder";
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
