export const claudeModel = {
  HAIKU: 'haiku',
  SONNET: 'sonnet',
  OPUS: 'opus',
  FABLE: 'fable',
} as const;

/*
 * The tools an agent may be given: the hub's own list, not everything the SDK ships. An agent's
 * tools are its blast radius, so a tool is offered only once someone decides it should be; the SDK
 * has more (it can message, schedule, push notifications, spawn agents). Adding one is a line here.
 * server/modules/library/agents.ts checks at compile time that every name exists in the SDK.
 */
export const claudeTools = [
  'Bash',
  'Edit',
  'Glob',
  'Grep',
  'NotebookEdit',
  'Read',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
  'Write',
] as const;

/*
 * The hub's own tools an agent may be given, by the name the agent's CLI knows them by: each is
 * served by the hub process itself (server/modules/claude/tools/), not by the SDK, and lets an agent
 * dispatch or consult other agents, follow, pause and stop their work, and ask or answer questions
 * along a delegate line. An agent's org chart lines grant them (server/modules/org/reach.ts
 * grantedHubTools); a name here in an agent's tool list grants nothing.
 */
export const hubTools = [
  'mcp__hub__agent_status',
  'mcp__hub__answer_agent',
  'mcp__hub__ask_agent',
  'mcp__hub__consult_agent',
  'mcp__hub__dispatch_agent',
  'mcp__hub__list_agents',
  'mcp__hub__pause_agent',
  'mcp__hub__resume_agent',
  'mcp__hub__stop_agent',
  'mcp__hub__wait_for_agents',
] as const;

export type HubToolName = (typeof hubTools)[number];

export const isHubTool = (name: string): name is HubToolName =>
  (hubTools as ReadonlyArray<string>).includes(name);

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;
