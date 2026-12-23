import type { AgentView } from '../../../shared/validation/Agent';
import { isHubTool, withAlwaysOnClaudeTools } from '../../../shared/validation/Claude';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import type { SessionMode } from '../../../shared/validation/Session';
import { composeContext } from '../claude/context/composeContext';
import { globRules } from '../claude/context/globRules';
import type { ContextRows } from '../claude/context/loadContext';
import type { RunOptions } from '../claude/execute';
import { bashIdleHooks } from '../bashIdle/hook';
import { proofSetupHooks } from '../proofSetup';
import { modeHooks } from '../claude/modeHook';
import { toolSearchHooks } from '../claude';
import type { HubToolSet } from '../claude/tools';
import { findMcpServers } from '../mcp/servers';
import { isWorkspacePath } from '../projects/workspace';
import { hubSettings } from '../settings/hubSettings';
import { recordRuleInjections } from './ruleInjections';

/*
 * What one turn of an agent runs with: the agent's own model, effort, tools and definition, in the
 * project directory the launch resolved, under the session's title, plus what the hub injects
 * after the definition (composeContext; a running session's CLI replays the prompt it started
 * with, so what changed since reaches it as a note with its next message, libraryDelivery.ts),
 * and the hook that sends its glob-triggered rules when it
 * touches a matching file (globRules). The one place a session's turn is configured. Everything
 * injected is read in one query per kind, as the agent's owner's own rows. Relevance-triggered
 * rules are not part of a turn's options: the hub sends them with the message itself
 * (sessions/relevance.ts). hubTools are the hub's own tools the session is granted now, worked out
 * again for each message (null for none: org/reach.ts grantedHubTools, by its org chart lines or, for an attach-granted
 * tool, by its name on the agent), already bound to the session (dispatch.ts); `tools` is the
 * agent's other tools plus their names, which lets the CLI run them. Every hub tool name on the
 * agent itself is left out of that list: an attach-granted one it names comes back through the
 * grant, and any other grants nothing.
 *
 * A turn in a project's shared folder (the cwd is a workspace) has that folder mounted read-only,
 * whatever its mode: only a worktree (worktrees/) or a no-project scratch folder is ever writable.
 * gitDir, the hub repository the folder or the worktree is checked out of, is mounted read-only
 * beside it (claude/confine.ts).
 *
 * A consult session's turn (shared/validation/Session.ts SessionMode) also gets the mode hook,
 * which denies every tool but Read, Grep and Glob (claude/modeHook.ts), and its folder (its scratch
 * folder too, with no project) mounted read-only. It is never served hub tools, so their names
 * leave its tool list; its other tools stay listed and the hook refuses them. A brief session's
 * turn gets the same hook, which refuses everything but those three, its hub tools included, while
 * its worktree or scratch folder stays writable and its hub tools stay served: the hook alone holds
 * it until its back brief is approved.
 *
 * Every run's turn cap is the hub's Max turns setting (settings/hubSettings.ts), read here for each
 * turn, so a change applies to the next message of every session. No agent has a cap of its own.
 */
type Hooks = NonNullable<RunOptions['hooks']>;

const mergedHooks = (...sets: Array<Hooks>): Hooks => {
  const merged: Hooks = {};
  for (const set of sets) {
    for (const [event, matchers] of Object.entries(set) as Array<
      [keyof Hooks, NonNullable<Hooks[keyof Hooks]>]
    >) {
      merged[event] = [...(merged[event] ?? []), ...matchers];
    }
  }
  return merged;
};

export const buildRunOptions = async (
  agent: AgentView,
  cwd: string,
  title: string,
  {
    sessionId,
    hubTools,
    lineContext,
    mode,
    rows,
    gitDir,
  }: {
    sessionId: string;
    hubTools: HubToolSet | null;
    lineContext: Array<LineContextBlock>;
    mode: SessionMode;
    // the session's runbooks, rules and always-on notes (loadContextRows, read for the session's project)
    rows: ContextRows;
    // set when cwd is the session's git worktree, or a project's shared folder that is the hub's
    // checkout: the repository it is checked out of, mounted read-only beside it (claude/confine.ts)
    gitDir?: string | undefined;
  },
): Promise<RunOptions> => {
  const { maxTurns } = await hubSettings();
  const { runbooks, rules, notes } = rows;
  const globHooks = globRules(rules, cwd, recordRuleInjections);
  const consult = mode === 'consult';
  const observe = mode === 'observe';
  const remoteMcp =
    consult || observe
      ? []
      : (await findMcpServers(agent.userId, agent.mcpServerIds)).map(
          ({ id, userId, name, url, secretId, oauthSecretId, sshServerId, sshPort }) => ({
            id,
            userId,
            name,
            url,
            secretId,
            oauthSecretId,
            sshServerId,
            sshPort,
          }),
        );
  // a work session's Bash calls are guarded against freezing (bashIdle/hook.ts); consult and brief
  // sessions have Bash denied by the mode hook, which has the only PreToolUse entry there
  const hooks =
    mode === 'work'
      ? mergedHooks(globHooks ?? {}, bashIdleHooks(), proofSetupHooks(sessionId), toolSearchHooks())
      : mergedHooks(
          globHooks ?? {},
          modeHooks(() => mode),
          toolSearchHooks(),
        );
  return {
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    // overrides defaultSettings.maxTurns in spawnCli
    maxTurns,
    tools: withAlwaysOnClaudeTools(
      [
        ...(observe ? [] : agent.tools.filter((name) => !isHubTool(name))),
        ...(hubTools === null || consult ? [] : hubTools.names),
      ],
      remoteMcp.length > 0,
    ),
    cwd,
    title,
    systemPrompt: agent.definition,
    context: composeContext({ runbooks, rules, lineContext, notes }).map((piece) => piece.part),
    hooks,
    ...(hubTools === null || consult ? {} : { hubTools }),
    ...(remoteMcp.length === 0 ? {} : { remoteMcp }),
    ...(consult || observe || isWorkspacePath(cwd) ? { readOnlyProject: true } : {}),
    ...(gitDir === undefined || consult || observe ? {} : { gitDir }),
  };
};
