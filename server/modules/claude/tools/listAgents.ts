import { tool } from '@anthropic-ai/claude-agent-sdk';
import { failure, toolText } from './contract';
import type { DispatchTargetEntry, HubOps } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * list_agents: the agents the caller's seat may dispatch, each with a one-line description of what
 * it is for and the projects dispatch_agent can start it in. The hub reads the list from the same
 * place dispatch_agent checks (org/reach.ts delegateReach), so an agent listed here is one a
 * dispatch accepts, and a project listed under it is one the dispatch launches in
 * (projects/launch.ts). Takes no input and changes nothing.
 */

export const LIST_AGENTS_DESCRIPTION =
  'List the agents you may dispatch with dispatch_agent: for each, its agentId, its name, a one-line description of what the agent is for, the projects you can start it in (projectId and name; a project counts as attached to an agent when it is attached to it by hand or linked to the org group its seat is in), and any project attached to it that is not ready yet (still being cloned, failed, or its folder gone), which dispatch_agent refuses. An agent with no project listed can still be started with no projectId. Takes no input; call it before dispatching to get the agentId and projectId to pass.';

const projectsText = (projects: DispatchTargetEntry['projects']): string =>
  projects
    .map(({ projectId, name }) => `${escapePromptText(name)} (projectId ${projectId})`)
    .join(', ');

const entryText = (entry: DispatchTargetEntry): string => {
  const parts = [
    entry.projects.length === 0
      ? 'no project it can start in; dispatch it with no projectId'
      : `projects: ${projectsText(entry.projects)}`,
    ...(entry.notReady.length === 0
      ? []
      : [`not ready, so dispatch_agent refuses them: ${projectsText(entry.notReady)}`]),
    ...(entry.backBrief ? ['it sends a back brief for your approval before it starts'] : []),
    ...(entry.maxRunning === null ? [] : [`at most ${entry.maxRunning} of it run at once`]),
  ];
  const described = entry.description === null ? '' : `${escapePromptText(entry.description)}; `;
  return `- ${escapePromptText(entry.name)} (agentId ${entry.agentId}): ${described}${parts.join('; ')}`;
};

export const listAgentsTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'list_agents',
    LIST_AGENTS_DESCRIPTION,
    {},
    async () => {
      try {
        const entries = await ops.agents();
        return toolText(
          entries.length === 0
            ? 'You have no agents to dispatch.'
            : ['You may dispatch:', ...entries.map(entryText)].join('\n'),
        );
      } catch (error) {
        return failure('List refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
