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

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;
