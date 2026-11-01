import type { claudeTools, hubTools } from '../../../shared/validation/Claude';
import { toolCategory } from '../../../shared/validation/ToolCatalog';
import type { ToolCatalog, ToolGroup } from '../../../shared/validation/ToolCatalog';

/*
 * The tool picker's catalog (shared/validation/ToolCatalog.ts): every tool the hub offers, the
 * SDK's (claudeTools) and its own (hubTools), mapped to a closed category and given a one-line
 * description. The two records below are exhaustive over the name lists, so adding a tool to
 * shared/validation/Claude.ts fails the build here until it has a category and a description.
 * Token costs are not part of the catalog.
 */

type Category = (typeof toolCategory)[number];

const LABELS: Record<Category, string> = {
  files: 'File access',
  shell: 'Shell',
  web: 'Internet access',
  work: 'Planning and notebooks',
  hub: 'Hub management',
  library: 'Library and org',
  git: 'Git',
};

const BUILTIN: Record<(typeof claudeTools)[number], { category: Category; description: string }> = {
  Read: { category: 'files', description: 'Reads a file from the workspace' },
  Write: { category: 'files', description: 'Creates or overwrites a file' },
  Edit: { category: 'files', description: 'Replaces exact text in a file' },
  Glob: { category: 'files', description: 'Finds files by name pattern' },
  Grep: { category: 'files', description: 'Searches file contents' },
  Bash: { category: 'shell', description: 'Runs a shell command in the workspace' },
  WebFetch: { category: 'web', description: 'Fetches a web page and reads it' },
  WebSearch: { category: 'web', description: 'Searches the web' },
  TodoWrite: { category: 'work', description: 'Keeps a task list while working' },
  NotebookEdit: { category: 'work', description: 'Edits cells of a Jupyter notebook' },
};

const CUSTOM: Record<(typeof hubTools)[number], { category: Category; description: string }> = {
  mcp__hub__dispatch_agent: {
    category: 'hub',
    description: 'Starts another agent on a task in a project',
  },
  mcp__hub__list_agents: {
    category: 'hub',
    description: 'Lists the agents this one may dispatch, with what each is for and its projects',
  },
  mcp__hub__wait_for_agents: {
    category: 'hub',
    description: 'Waits for dispatched agents to finish and returns their results',
  },
  mcp__hub__agent_status: {
    category: 'hub',
    description: 'Checks how a dispatched agent is doing',
  },
  mcp__hub__stop_agent: { category: 'hub', description: 'Stops a dispatched agent' },
  mcp__hub__pause_agent: {
    category: 'hub',
    description: 'Holds a dispatched agent after its current run',
  },
  mcp__hub__resume_agent: { category: 'hub', description: 'Lets a paused agent run again' },
  mcp__hub__answer_agent: {
    category: 'hub',
    description: 'Answers a question a dispatched agent asked',
  },
  mcp__hub__ask_agent: {
    category: 'hub',
    description: 'Asks the agent that dispatched this one a question',
  },
  mcp__hub__consult_agent: {
    category: 'hub',
    description: 'Asks another agent a read-only question',
  },
  mcp__hub__view_org: {
    category: 'library',
    description:
      'Reads the org chart: who may dispatch and consult whom, and what each agent is told',
  },
};

const groupsOf = (
  source: ToolGroup['source'],
  tools: Record<string, { category: Category; description: string }>,
): Array<ToolGroup> =>
  toolCategory.flatMap((category) => {
    const names = Object.keys(tools)
      .filter((name) => tools[name]?.category === category)
      .sort((a, b) => (a < b ? -1 : 1));
    return names.length === 0
      ? []
      : [
          {
            source,
            category,
            label: LABELS[category],
            tools: names.map((name) => ({ name, description: tools[name]?.description ?? '' })),
          },
        ];
  });

// Built-in first, then custom; each in category order. A category with no tool has no group.
export const toolCatalog = (): ToolCatalog => ({
  groups: [...groupsOf('builtin', BUILTIN), ...groupsOf('custom', CUSTOM)],
});
