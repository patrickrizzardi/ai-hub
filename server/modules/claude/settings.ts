import type { Options } from '@anthropic-ai/claude-agent-sdk';

/*
 * ProjectSettings: the long-lasting, project-wide knobs. Set once, overridden rarely.
 * Every field has a default below, so a caller passes only what it changes.
 */
export type ProjectSettings = Pick<
  Options,
  | 'maxTurns'
  | 'thinking'
  | 'settingSources'
  | 'includePartialMessages'
  | 'allowDangerouslySkipPermissions'
  | 'env'
  | 'settings'
>;

// env REPLACES the subprocess environment, so this is an allowlist: only what is listed reaches
// the CLI. PATH and HOME are what any command needs; add a name here when a project needs one.
export const cliEnv: NonNullable<ProjectSettings['env']> = {
  PATH: process.env['PATH'],
  HOME: process.env['HOME'],
  CLAUDE_CODE_OAUTH_TOKEN: Bun.env['CLAUDE_CODE_OAUTH_TOKEN'],
};

// The CLI's own settings: no auto memory, and no attribution lines in what it writes.
export const cliSettings = { autoMemoryEnabled: false, attribution: false };

/*
 * An agent's CLI settings: the above, and the prompt cache's time to live pinned at 1 hour for the
 * agent's conversation. Left unset the CLI picks it (1 hour on a subscription within its limits,
 * 5 minutes on an API key), and 5 minutes would make every resume after a short break write the
 * whole conversation into the cache again. The relevance picker's one-shot calls keep the CLI's
 * choice. The cache-miss detector reads the time to live from each request's numbers
 * (cacheMiss.ts).
 */
export const agentCliSettings = {
  ...cliSettings,
  promptCacheTtl: '1h',
} satisfies Exclude<NonNullable<ProjectSettings['settings']>, string>;

export const defaultSettings: ProjectSettings = {
  maxTurns: 50,
  // summarized makes thinking deltas actually carry text
  thinking: { type: 'adaptive', display: 'summarized' },
  // no filesystem settings: the hub, not the host's ~/.claude, decides what a session sees
  settingSources: [],
  // live deltas need the raw API stream events
  includePartialMessages: true,
  allowDangerouslySkipPermissions: true,
  env: cliEnv,
  settings: agentCliSettings,
};
