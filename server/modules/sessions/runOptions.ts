import type { AgentView } from '../../../shared/validation/Agent';
import { isHubTool } from '../../../shared/validation/Claude';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import type { SessionMode } from '../../../shared/validation/Session';
import { composeContext } from '../claude/context/composeContext';
import { globRules } from '../claude/context/globRules';
import type { loadContextRows } from '../claude/context/loadContext';
import type { RunOptions } from '../claude/execute';
import { modeHooks } from '../claude/modeHook';
import type { HubToolSet } from '../claude/tools';
import { currentMode } from './modes';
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
 * A consult session's turn (shared/validation/Session.ts SessionMode) also gets the mode hook,
 * which denies every tool but Read, Grep and Glob (claude/modeHook.ts), and its project folder
 * (its scratch folder, with no project) mounted read-only. It is never served hub tools, so their
 * names leave its tool list; its other tools stay listed and the hook refuses them. A brief
 * session's turn gets the same hook, which refuses everything but those three, its hub tools
 * included, while its project stays writable and its hub tools stay served: the hook alone holds it
 * until its back brief is approved. An accept session's turn is held the same way, read_task and
 * accept_task let through as well.
 *
 * The hook reads the session's mode on every call (modes.ts currentMode), since a card's backbrief
 * changes a session's mode while its turn runs (board/backbrief.ts). Every turn that could be
 * changed so gets it: one not in work mode, and a work session served hub tools, through which its
 * accept can wait. A work session with no hub tools never changes mode mid-turn and runs without it.
 */
export const buildRunOptions = (
  agent: AgentView,
  cwd: string,
  title: string,
  {
    hubTools,
    lineContext,
    mode,
    sessionId,
    rows,
    gitDir,
  }: {
    hubTools: HubToolSet | null;
    lineContext: Array<LineContextBlock>;
    // the mode the turn starts in; its tool calls follow the session's later changes (see the header)
    mode: SessionMode;
    sessionId: string;
    // the session's runbooks and rules (loadContextRows, read for the session's project)
    rows: Awaited<ReturnType<typeof loadContextRows>>;
    // set when cwd is the session's git worktree: the repository it is checked out of, mounted
    // read-only beside it (claude/confine.ts)
    gitDir?: string | undefined;
  },
): RunOptions => {
  const { runbooks, rules } = rows;
  const globHooks = globRules(rules, cwd, recordRuleInjections);
  const consult = mode === 'consult';
  const held = mode !== 'work' || hubTools !== null;
  const hooks = held
    ? { ...globHooks, ...modeHooks(() => currentMode(sessionId, mode)) }
    : globHooks;
  return {
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    tools: [
      ...agent.tools.filter((name) => !isHubTool(name)),
      ...(hubTools === null || consult ? [] : hubTools.names),
    ],
    cwd,
    title,
    systemPrompt: agent.definition,
    context: composeContext({ runbooks, rules, lineContext }).map((piece) => piece.part),
    ...(hooks === null ? {} : { hooks }),
    ...(hubTools === null || consult ? {} : { hubTools }),
    ...(consult ? { readOnlyProject: true } : {}),
    ...(gitDir === undefined || consult ? {} : { gitDir }),
  };
};
