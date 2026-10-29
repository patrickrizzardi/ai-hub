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
  settings: cliSettings,
};
