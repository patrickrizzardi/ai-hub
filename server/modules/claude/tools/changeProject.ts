import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, ProjectMove, ProjectRef } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * change_project: moves the calling session, and only it, to another project attached to its agent,
 * or to no project (a scratch folder), and the hub restarts its step there (sessions/hubProject.ts,
 * sessions/moveSoon.ts). The turn that calls it keeps the folder it started in: a run is confined to
 * one folder chosen when it starts (claude/confine.ts), and the session row it moves is read again at
 * the start of every turn (sessions/dispatch.ts), so the restart is what puts the work in the new
 * folder. Granted by attaching it to the agent (shared/validation/Claude.ts
 * attachedHubTools), so only the agents the owner ticks it on can move; every other agent stays in
 * the project it started in. The answer arrives at once.
 *
 * Called with no projectId it moves nothing and lists where the session is and which projects it may
 * move to: an agent told to go to a project by name has only names, and no other tool it holds shows
 * it the ids (list_agents needs a seat in the org chart), so a call that needed an id to find the
 * ids would leave it unable to use the tool.
 */

export const CHANGE_PROJECT_DESCRIPTION =
  "Move this session to another project, or to no project. The hub then stops this step and starts your next one in the new folder, with a message saying so; nothing you do in this step reaches the new folder, so end it now. A project's shared folder is read-only: to change files there, create a worktree (worktree_create) after the move. No project is an empty scratch folder that is emptied after every run, so nothing written there persists. It moves only your own session, and only to a project attached to you (by hand or through your org group) and ready; any other project is refused, with the ones you can move to listed. Only the owner attaches projects. Moving to the project you are in changes nothing and says so. While the session has a git worktree it cannot move: remove it first (worktree_remove).";

const inputSchema = {
  projectId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      'A project id from the list this tool gives when called without one; null moves you to no project; leave out to move nothing and list where you are and where you can move',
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
  return `Your session now belongs to ${where}. The hub now stops this step and starts your next one in ${folder}, with a message saying so; nothing you do in this step reaches it, so end it now.`;
};

export const changeProjectTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('change_project', CHANGE_PROJECT_DESCRIPTION, inputSchema, async ({ projectId }) => {
    try {
      return toolText(outcomeText(await ops.changeProject(projectId)));
    } catch (error) {
      return failure('Move refused', error);
    }
  });
