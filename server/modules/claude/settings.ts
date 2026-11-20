import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { hubSettingSpecs } from '../../../shared/validation/HubSettings';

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

/*
 * env REPLACES the subprocess environment, so this is an allowlist: only what is listed reaches
 * the CLI. PATH and HOME are what any command needs. Nothing secret is here: the hub's environment
 * holds no Claude token. An agent's turn adds its project's secrets and hands its account's token
 * to the sandbox on a descriptor (execute.ts, confine.ts); the hub's own one-shot calls add the
 * token of the account they run on (withToken). Each call makes a new object, since the SDK writes
 * into the one it is given, and every launch passes one made for it (execute.ts, tokenMeter.ts,
 * haikuPicker.ts, secrets/modelCheck.ts). defaultSettings.env below is one object made at load,
 * which each of those launches replaces with its own.
 */
export const cliEnv = (): Record<string, string | undefined> => ({
  PATH: process.env['PATH'],
  HOME: process.env['HOME'],
});

/*
 * The environment of a CLI the hub starts for its own call (a relevance pick, a token count), which
 * runs no tool and no agent: cliEnv plus the token, in the variable the CLI reads it from.
 */
export const withToken = (token: string): Record<string, string | undefined> => ({
  ...cliEnv(),
  CLAUDE_CODE_OAUTH_TOKEN: token,
});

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
  // only for a launch that sets none; an agent's run takes the hub's Max turns setting
  // (sessions/runOptions.ts)
  maxTurns: hubSettingSpecs.maxTurns.fallback,
  // summarized makes thinking deltas actually carry text
  thinking: { type: 'adaptive', display: 'summarized' },
  // no filesystem settings: the hub, not the host's ~/.claude, decides what a session sees
  settingSources: [],
  // live deltas need the raw API stream events
  includePartialMessages: true,
  allowDangerouslySkipPermissions: true,
  // never left out: without it the SDK hands the CLI the hub's whole environment
  env: cliEnv(),
  settings: agentCliSettings,
};
