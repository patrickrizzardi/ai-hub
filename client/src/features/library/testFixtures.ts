import type { Agent, AgentDetailView } from './api/types';

/*
 * Fixed answers the Library's test server (testServer.tsx) gives: an agent's prompt budget and the
 * text behind it, and the tool catalog. Kept apart so the server file holds only its routes.
 */

/**
 * An agent's prompt budget as the server measures it: five items in request order, of which the
 * CLI writes two and one is deferred. `promptOf` serves the text behind the same items, so the two reads agree.
 */
export const breakdownItems = (row: Agent): AgentDetailView['contextBreakdown']['items'] => [
  { kind: 'tools', label: 'Tools', tokens: 900, runningTokens: 900, note: 'The tool schemas.' },
  {
    kind: 'cli',
    label: 'Claude Code system line',
    tokens: 28,
    runningTokens: 928,
    note: 'The CLI’s own system line, plus a fixed overhead every real request carries.',
  },
  {
    kind: 'agent',
    label: 'Agent definition',
    tokens: row.definitionTokens ?? 400,
    runningTokens: 928 + (row.definitionTokens ?? 400),
  },
  {
    kind: 'environment',
    label: 'Environment',
    tokens: 300,
    runningTokens: 1628,
    note: 'Counted for the default model; the real block differs by a few tokens.',
  },
  {
    kind: 'hubTools',
    label: 'Hub tools',
    tokens: 600,
    runningTokens: 1628,
    deferred: true,
    note: 'Deferred: not in the up-front total.',
  },
];

/** The text behind each of `breakdownItems`, as GET /agents/:id/prompt answers it. */
export const promptOf = (row: Agent): unknown => ({
  items: breakdownItems(row).map(({ kind, label, tokens, note }) => ({
    kind,
    label,
    tokens,
    text: {
      tools: row.tools.join('\n'),
      cli: null,
      agent: `<agent-definition>\n${row.definition}\n</agent-definition>`,
      environment: null,
      hubTools: 'dispatch',
    }[kind as 'tools' | 'cli' | 'agent' | 'environment' | 'hubTools'],
    ...(note === undefined ? {} : { note: kind === 'tools' ? 'Only the names are shown.' : note }),
  })),
});

/** The tool catalog, as GET /tools answers it. */
export const toolCatalog = {
  groups: [
    {
      source: 'builtin',
      category: 'files',
      label: 'File access',
      tools: [
        { name: 'Read', label: 'Read', description: 'Read files' },
        { name: 'Edit', label: 'Edit', description: 'Edit files' },
      ],
    },
    {
      source: 'custom',
      category: 'agents',
      label: 'Agent tools',
      tools: [
        {
          name: 'mcp__hub__dispatch_agent',
          label: 'Org Dispatch',
          description: 'Start another agent',
        },
        {
          name: 'mcp__hub__stop_agent',
          label: 'Org Stop',
          description: 'Stop a running agent',
        },
      ],
    },
    {
      source: 'custom',
      category: 'board',
      label: 'Task board',
      tools: [
        { name: 'mcp__hub__move_task', label: 'Board Move Task', description: 'Move a card' },
        { name: 'mcp__hub__read_board', label: 'Board Read', description: 'List the cards' },
        { name: 'mcp__hub__read_task', label: 'Board Read Task', description: 'Read a card' },
        { name: 'mcp__hub__update_task', label: 'Board Update Task', description: 'Edit a card' },
      ],
    },
    {
      source: 'custom',
      category: 'notes',
      label: 'Agent notes',
      tools: [
        {
          name: 'mcp__hub__propose_notes_cleanup',
          label: 'Propose Notes Cleanup',
          description: 'Proposes archiving or merging notes',
        },
      ],
    },
    {
      source: 'custom',
      category: 'hubSuggestions',
      label: 'Hub suggestions',
      tools: [
        {
          name: 'mcp__hub__suggest_hub_change',
          label: 'Hub Suggest Change',
          description: "Tells the owner what change the hub's own code needs",
        },
      ],
    },
    {
      source: 'custom',
      category: 'library',
      label: 'Library tools',
      tools: [{ name: 'mcp__hub__view_org', label: 'Org View', description: 'Read the org chart' }],
    },
  ],
};
