import { tool } from '@anthropic-ai/claude-agent-sdk';
import { failure, toolText } from './contract';
import type { HubOps, LibraryProjectEntry } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * list_projects: the caller's user's projects, read only, each with its one-line description, its
 * status and where it lives, read through the projects module (sessions/hubLibrary.ts). An agent
 * choosing a project to dispatch into, or a project for an agent's projectIds (write_agent), reads
 * the ids here. Granted by attaching it to the agent (shared/validation/Claude.ts
 * attachedHubTools). Changes nothing; write_project proposes a new description, the one edit an
 * agent may propose, and no hub tool creates a project or changes anything else about one.
 */

export const LIST_PROJECTS_DESCRIPTION =
  "List the owner's projects (read-only): each one's projectId, name, one-line description, status (ready, cloning, or clone failed with its reason) and where it lives (GitHub address, workspace folder, or both). Only a ready project can be launched in. Use it to pick the project for dispatch_agent or the projectIds of write_agent. To propose a new description for a project, use write_project; no tool creates a project or changes anything else about one.";

const inputSchema = {};

const STATUS: Record<LibraryProjectEntry['status'], (project: LibraryProjectEntry) => string> = {
  ready: () => 'ready',
  cloning: () => 'cloning, not ready to launch in yet',
  failed: (project) =>
    `clone failed (${project.failure ?? 'no reason given'}), cannot be launched in`,
};

const placeText = ({ githubUrl, workspacePath }: LibraryProjectEntry): string =>
  [
    ...(githubUrl === null ? [] : [githubUrl]),
    ...(workspacePath === null ? [] : [`workspace ${workspacePath}`]),
  ].join(', ') || 'nowhere yet';

const listText = (projects: Array<LibraryProjectEntry>): string =>
  projects.length === 0
    ? 'The owner has no projects.'
    : [
        'Projects:',
        ...projects.map(
          (project) =>
            `- ${escapePromptText(project.name)} (projectId ${project.id}; ${STATUS[project.status](project)}; at ${placeText(project)}): ${project.description === '' ? 'no description' : escapePromptText(project.description)}`,
        ),
      ].join('\n');

export const listProjectsTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'list_projects',
    LIST_PROJECTS_DESCRIPTION,
    inputSchema,
    async () => {
      try {
        return toolText(listText(await ops.libraryProjects()));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
