import type { claudeTools, hubTools } from '../../../shared/validation/Claude';
import { toolCategory } from '../../../shared/validation/ToolCatalog';
import type { ToolCatalog, ToolGroup } from '../../../shared/validation/ToolCatalog';

/*
 * The tool picker's catalog (shared/validation/ToolCatalog.ts): every tool the hub offers, the
 * SDK's (claudeTools) and its own (hubTools), mapped to a closed category, a friendly label and a
 * one-line description. The label is what the owner reads as the tool's name in the UI, and it
 * lives only here; the CLI name stays the tool's identity everywhere else (the agent's stored
 * tools, its prompt). The two records below are exhaustive over the name lists, so adding a tool
 * to shared/validation/Claude.ts fails the build here until it has a category, a label and a
 * description. Token costs are not part of the catalog.
 */

type Category = (typeof toolCategory)[number];

interface Entry {
  category: Category;
  label: string;
  description: string;
}

const LABELS: Record<Category, string> = {
  files: 'File access',
  shell: 'Shell',
  web: 'Internet access',
  work: 'Planning and notebooks',
  hub: 'Hub management',
  library: 'Library tools',
  board: 'Task board',
  planning: 'Planning',
  git: 'Git',
};

const BUILTIN: Record<(typeof claudeTools)[number], Entry> = {
  Read: { category: 'files', label: 'Read', description: 'Reads a file from the workspace' },
  Write: { category: 'files', label: 'Write', description: 'Creates or overwrites a file' },
  Edit: { category: 'files', label: 'Edit', description: 'Replaces exact text in a file' },
  Glob: { category: 'files', label: 'Glob', description: 'Finds files by name pattern' },
  Grep: { category: 'files', label: 'Grep', description: 'Searches file contents' },
  Bash: { category: 'shell', label: 'Bash', description: 'Runs a shell command in the workspace' },
  WebFetch: {
    category: 'web',
    label: 'WebFetch',
    description: 'Fetches a web page and reads it',
  },
  WebSearch: { category: 'web', label: 'WebSearch', description: 'Searches the web' },
  TodoWrite: {
    category: 'work',
    label: 'TodoWrite',
    description: 'Keeps a task list while working',
  },
  NotebookEdit: {
    category: 'work',
    label: 'NotebookEdit',
    description: 'Edits cells of a Jupyter notebook',
  },
};

const CUSTOM: Record<(typeof hubTools)[number], Entry> = {
  mcp__hub__read_board: {
    category: 'board',
    label: 'Board Read',
    description: 'Lists the task board cards the agent can see',
  },
  mcp__hub__read_task: {
    category: 'board',
    label: 'Board Read Task',
    description: 'Reads one card whole: its dependencies, checklist, notes and history',
  },
  mcp__hub__accept_task: {
    category: 'board',
    label: 'Board Accept Task',
    description: 'Starts a queued card assigned to the agent',
  },
  mcp__hub__move_task: {
    category: 'board',
    label: 'Board Move Task',
    description: 'Moves a card to another status, where the move rules allow it',
  },
  mcp__hub__update_task: {
    category: 'board',
    label: 'Board Update Task',
    description: "Edits a card's fields, notes and checklist",
  },
  mcp__hub__create_task: {
    category: 'board',
    label: 'Board Create Task',
    description: 'Adds a card to the backlog',
  },
  mcp__hub__create_plan: {
    category: 'board',
    label: 'Board Create Plan',
    description: 'Adds a plan that groups cards',
  },
  mcp__hub__record_lesson: {
    category: 'board',
    label: 'Board Record Lesson',
    description: "Records a lesson from a plan's after action review, pending a lead's approval",
  },
  mcp__hub__review_lesson: {
    category: 'board',
    label: 'Board Review Lesson',
    description: 'Approves or archives a lesson written by an agent this one leads',
  },
  mcp__hub__plan_start: {
    category: 'planning',
    label: 'Plan Start',
    description: 'Opens a guided planning session and asks its first question',
  },
  mcp__hub__plan_answer: {
    category: 'planning',
    label: 'Plan Answer',
    description: "Answers a planning session's question; a refused answer says why",
  },
  mcp__hub__plan_defer: {
    category: 'planning',
    label: 'Plan Defer',
    description: 'Skips the current planning question for now; it stays needed',
  },
  mcp__hub__plan_revisit: {
    category: 'planning',
    label: 'Plan Revisit',
    description: 'Reopens an earlier planning answer and the answers built on it',
  },
  mcp__hub__plan_abandon: {
    category: 'planning',
    label: 'Plan Abandon',
    description:
      'Ends a planning session without committing it, cancelling its open card and empty plan',
  },
  mcp__hub__plan_status: {
    category: 'planning',
    label: 'Plan Status',
    description: "Shows where a planning session is, or lists the agent's open ones",
  },
  mcp__hub__watch: {
    category: 'board',
    label: 'Board Watch',
    description: 'Watches a card or a plan, waking the agent on each status change',
  },
  mcp__hub__unwatch: {
    category: 'board',
    label: 'Board Unwatch',
    description: 'Stops watching a card or a plan',
  },
  mcp__hub__dispatch_agent: {
    category: 'hub',
    label: 'Org Dispatch',
    description: 'Starts another agent on a task in a project',
  },
  mcp__hub__list_agents: {
    category: 'hub',
    label: 'Org List',
    description: 'Lists the agents this one may dispatch, with what each is for and its projects',
  },
  mcp__hub__wait_for_agents: {
    category: 'hub',
    label: 'Org Wait',
    description: 'Waits for dispatched agents to finish and returns their results',
  },
  mcp__hub__agent_status: {
    category: 'hub',
    label: 'Org Status',
    description: 'Checks how a dispatched agent is doing',
  },
  mcp__hub__stop_agent: {
    category: 'hub',
    label: 'Org Stop',
    description: 'Stops a dispatched agent and every agent below it',
  },
  mcp__hub__pause_agent: {
    category: 'hub',
    label: 'Org Pause',
    description: 'Holds a dispatched agent after its current run',
  },
  mcp__hub__resume_agent: {
    category: 'hub',
    label: 'Org Resume',
    description: 'Lets a paused agent run again',
  },
  mcp__hub__answer_agent: {
    category: 'hub',
    label: 'Org Answer',
    description: 'Answers a question a dispatched agent asked',
  },
  mcp__hub__ask_agent: {
    category: 'hub',
    label: 'Org Ask',
    description: 'Asks the agent that dispatched this one a question',
  },
  mcp__hub__consult_agent: {
    category: 'hub',
    label: 'Org Consult',
    description: 'Asks another agent a read-only question',
  },
  mcp__hub__change_project: {
    category: 'hub',
    label: 'Hub Change Project',
    description:
      "Moves this agent's own session to another project attached to it, or to no project, from its next message",
  },
  mcp__hub__view_org: {
    category: 'library',
    label: 'Org View',
    description:
      'Reads the org chart: who may dispatch and consult whom, and what each agent is told',
  },
  mcp__hub__read_agent: {
    category: 'library',
    label: 'Library Read Agent',
    description: "Reads the owner's agents: the list, or one agent's whole definition and settings",
  },
  mcp__hub__list_projects: {
    category: 'library',
    label: 'Library List Projects',
    description:
      "Lists the owner's projects: each one's id, description, whether it is ready and where it lives",
  },
  mcp__hub__read_role: {
    category: 'library',
    label: 'Library Read Role',
    description:
      "Reads the owner's roles: the list, or who holds one role and which rules and runbooks it carries",
  },
  mcp__hub__read_rule: {
    category: 'library',
    label: 'Library Read Rule',
    description: "Reads the owner's rules: the list, or one rule's whole text and trigger",
  },
  mcp__hub__read_runbook: {
    category: 'library',
    label: 'Library Read Runbook',
    description: "Reads the owner's runbooks: the list, or one runbook's whole text",
  },
  mcp__hub__write_agent: {
    category: 'library',
    label: 'Library Write Agent',
    description: "Proposes a new agent or a change to one; it waits for the owner's approval",
  },
  mcp__hub__delete_agent: {
    category: 'library',
    label: 'Library Delete Agent',
    description: 'Proposes deleting an agent; nothing goes until the owner approves',
  },
  mcp__hub__delete_rule: {
    category: 'library',
    label: 'Library Delete Rule',
    description: 'Proposes deleting a rule; nothing goes until the owner approves',
  },
  mcp__hub__delete_runbook: {
    category: 'library',
    label: 'Library Delete Runbook',
    description: 'Proposes deleting a runbook; nothing goes until the owner approves',
  },
  mcp__hub__delete_role: {
    category: 'library',
    label: 'Library Delete Role',
    description: 'Proposes deleting a role; nothing goes until the owner approves',
  },
  mcp__hub__write_role: {
    category: 'library',
    label: 'Library Write Role',
    description: "Proposes a new role or a new name for one; it waits for the owner's approval",
  },
  mcp__hub__write_org: {
    category: 'library',
    label: 'Library Write Org Chart',
    description:
      "Proposes seats and lines for the org chart, several as one request; it waits for the owner's approval",
  },
  mcp__hub__write_project: {
    category: 'library',
    label: 'Library Write Project',
    description:
      "Proposes a new one-line description for a project, nothing else; it waits for the owner's approval",
  },
  mcp__hub__write_rule: {
    category: 'library',
    label: 'Library Write Rule',
    description: "Proposes a new rule or a change to one; it waits for the owner's approval",
  },
  mcp__hub__write_runbook: {
    category: 'library',
    label: 'Library Write Runbook',
    description: "Proposes a new runbook or a change to one; it waits for the owner's approval",
  },
};

const groupsOf = (source: ToolGroup['source'], tools: Record<string, Entry>): Array<ToolGroup> =>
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
            tools: names.map((name) => ({
              name,
              label: tools[name]?.label ?? name,
              description: tools[name]?.description ?? '',
            })),
          },
        ];
  });

// Built-in first, then custom; each in category order. A category with no tool has no group.
export const toolCatalog = (): ToolCatalog => ({
  groups: [...groupsOf('builtin', BUILTIN), ...groupsOf('custom', CUSTOM)],
});
