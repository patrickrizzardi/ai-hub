import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import type { SessionMode } from '../../../shared/validation/Session';
import type { RunOptions } from './execute';

/*
 * What a session's mode (shared/validation/Session.ts) lets its agent run, enforced by a PreToolUse
 * hook the SDK calls in the hub process before every tool call: built-in tools, MCP tools (the
 * hub's own included) and a subagent call alike, since the hook has no matcher. The tool list
 * itself is left as it is; the hook alone decides.
 *
 *  - work     no restriction: the hook says nothing and the agent's tool settings decide.
 *  - consult  only the tools in CONSULT_TOOLS run; every other call is denied with a reason the
 *             model reads in place of the tool's result.
 *  - brief    the same tools as consult, denied with a reason of its own: the agent is writing a
 *             back brief and nothing else runs until its dispatcher approves it.
 *  - accept   the tools in ACCEPT_TOOLS: consult's, plus read_task and accept_task, so a worker
 *             whose card waits on its leader's answer to its backbrief can read and brief again,
 *             and nothing else runs until the leader approves (board/backbrief.ts).
 *
 * The mode is read through a getter on every call (sessions/modes.ts currentMode), so a run whose
 * mode changes while it runs is held to the new mode from its next tool call: an accept that waits
 * restricts the very run that made it.
 *
 * A hook that throws lets the tool run (the SDK treats a failed hook as no decision), so the body is
 * wrapped and any error denies the call: the hook fails closed. The project folder of a consult
 * session (its scratch folder when the asker had no project) is also mounted read-only
 * (confine.ts), so a write the hook somehow let through still fails in the kernel; a brief or
 * accept session's is not, and the hook alone holds it.
 */

export const CONSULT_TOOLS: ReadonlyArray<string> = ['Read', 'Grep', 'Glob'];

export const CONSULT_DENIED_REASON =
  'Denied by the hub: you are a read-only consultant in this session, so only Read, Grep and Glob run. You cannot change files, run commands or start other agents. Answer the question from what you can read.';

export const BRIEF_DENIED_REASON =
  'Denied by the hub: you are writing a back brief, so only Read, Grep and Glob run until the agent that dispatched you approves it. Do not start the work: restate the task and how you will carry it out, then stop.';

export const ACCEPT_TOOLS: ReadonlyArray<string> = [
  ...CONSULT_TOOLS,
  'mcp__hub__read_task',
  'mcp__hub__accept_task',
];

export const ACCEPT_DENIED_REASON =
  "Denied by the hub: your card waits on your leader's answer to your backbrief, so only Read, Grep, Glob, read_task and accept_task run until the leader approves it. Do not start the work. If the card is queued (read_task shows it), accept it with accept_task and a backbrief; otherwise end your turn, and you are woken with the answer.";

export const CHECK_FAILED_REASON =
  'Denied by the hub: it could not check this tool call, so the call did not run.';

const allowedIn: Record<SessionMode, { tools: ReadonlyArray<string>; reason: string } | null> = {
  work: null,
  consult: { tools: CONSULT_TOOLS, reason: CONSULT_DENIED_REASON },
  brief: { tools: CONSULT_TOOLS, reason: BRIEF_DENIED_REASON },
  accept: { tools: ACCEPT_TOOLS, reason: ACCEPT_DENIED_REASON },
};

const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  },
});

// No decision for a call the mode allows, a denial for any other, and a denial when anything fails.
const decide = (getMode: () => SessionMode, input: HookInput): HookJSONOutput => {
  try {
    const allowed = allowedIn[getMode()];
    if (allowed === null) return {};
    if (input.hook_event_name === 'PreToolUse' && allowed.tools.includes(input.tool_name)) {
      return {};
    }
    return deny(allowed.reason);
  } catch (error) {
    console.error('The mode hook failed, so the tool call was denied', error);
    return deny(CHECK_FAILED_REASON);
  }
};

// The hook itself, as the SDK calls it.
export const modeHook =
  (getMode: () => SessionMode): HookCallback =>
  async (input) =>
    Promise.resolve(decide(getMode, input));

// How long the CLI waits on the hook, in seconds; it answers from memory, well within this.
const HOOK_TIMEOUT_SECONDS = 5;

// The hook as RunOptions carries it.
export const modeHooks = (getMode: () => SessionMode): NonNullable<RunOptions['hooks']> => ({
  PreToolUse: [{ hooks: [modeHook(getMode)], timeout: HOOK_TIMEOUT_SECONDS }],
});
