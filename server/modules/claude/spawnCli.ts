import { startup } from '@anthropic-ai/claude-agent-sdk';
import { withToolSearch } from '../../../shared/validation/Claude';
import type { Options, SessionStore, WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import { confinedSpawn } from './confine';
import type { RunOptions, SessionRef } from './execute';
import { defaultSettings } from './settings';
import type { ProjectSettings } from './settings';
import { sandboxCwdOf } from '../sandbox/worktreeMount';
import { hubServer } from './tools';
import type { TurnAccess } from './turnAccess';

// Not a caller option: the hub injects context through runbooks. Omitting `skills` is NOT "off"
// (the CLI's own defaults still apply), so an empty list is pinned and spread last in spawnCli().
const pinned: Pick<Options, 'skills'> = { skills: [] };

// startup spawns the subprocess ahead of the prompt so we do not pay a cold boot on first token.
// Spread order: defaults, then caller. A key the caller leaves out falls back to the default;
// a key the caller omits entirely never reaches the SDK as undefined.
// The hub's tools ride in mcpServers as the server `hub`, next to any server the caller passed.
export const spawnCli = async (
  session: SessionRef,
  { hubTools, readOnlyProject = false, gitDir, ...options }: Omit<RunOptions, 'context'>,
  settings: Partial<ProjectSettings>,
  {
    abortController,
    store,
    access,
  }: { abortController: AbortController; store: SessionStore; access: TurnAccess },
): Promise<WarmQuery> =>
  startup({
    options: {
      ...defaultSettings,
      ...settings,
      env: access.env,
      ...options,
      tools: withToolSearch(options.tools),
      cwd: sandboxCwdOf(options.cwd),
      ...(hubTools === undefined || hubTools.tools.length === 0
        ? {}
        : { mcpServers: { ...options.mcpServers, ...hubServer(hubTools) } }),
      // allowedTools mirrors tools: what the session can see is also what runs without a prompt
      allowedTools: withToolSearch(options.tools),
      abortController,
      // resume replays the transcript from the store; otherwise the hub's id names the new one
      ...(session.resume ? { resume: session.id } : { sessionId: session.id }),
      sessionStore: store,
      // each entry is appended as the CLI writes it, so the stored transcript (GET .../messages)
      // holds a long turn's steps while it runs; the default batches them until the turn ends
      sessionStoreFlush: 'eager',
      ...pinned,
      // the agent process runs confined to its project directory (confine.ts), its account's token
      // on a descriptor, its project's services on their sandbox ports, its toolchains mounted
      spawnClaudeCodeProcess: confinedSpawn(options.cwd, {
        readOnly: readOnlyProject,
        token: access.token,
        redactor: access.redactor,
        services: access.routes,
        toolchains: access.toolchains,
        projectCache: access.projectCache,
        sessionId: session.id,
        ...(gitDir === undefined ? {} : { gitDir }),
      }),
    },
  });
