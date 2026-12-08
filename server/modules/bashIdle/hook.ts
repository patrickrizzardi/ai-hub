import type { HookCallback, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import type { RunOptions } from '../claude/execute';
import { isWaitLoop, WAIT_LOOP_REFUSAL } from './refusal';

/*
 * The pre-call hook for the Bash tool (the SDK calls it in the hub before every Bash call) that
 * keeps a call from freezing on a command that never returns:
 *
 *  - a command with a hand-written until/while … sleep wait loop is denied, with the reason the
 *    agent reads in place of the result (refusal.ts);
 *  - any other command gets one line in front of it that starts the call's guard (run/guard.ts) in
 *    the background. The command itself stays as written and runs in the same shell, so its output,
 *    exit status, `cd` and `$?` are as without the hook, and the CLI's own tracking of the working
 *    directory still works.
 *
 * A call that runs in the background (`run_in_background`) is neither refused nor guarded: the
 * agent expects it to go on and is not waiting on it.
 *
 * The line: `( setsid hub-run guard $$ & )` starts the guard in a subshell that ends at once, so the
 * guard is no job of the shell (`wait` and `$!` are untouched) and, under setsid, in a session and
 * process group of its own, outside the tree it watches. Its output goes to a log in /tmp, never to
 * the call's. $$ is the shell's pid in a subshell too. A hub-run that cannot start leaves the
 * command unguarded and says so in that log.
 */

export const GUARD_LINE = `( setsid hub-run guard $$ >>"\${TMPDIR:-/tmp}/hub-idle.log" 2>&1 & )`;

const HOOK_TIMEOUT_SECONDS = 5;

const commandOf = (toolInput: unknown): { command: string; background: boolean } | null => {
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  if (!('command' in toolInput) || typeof toolInput.command !== 'string') return null;
  return {
    command: toolInput.command,
    background: 'run_in_background' in toolInput && toolInput.run_in_background === true,
  };
};

export const decideBashCall = (toolInput: unknown): HookJSONOutput => {
  const call = commandOf(toolInput);
  // not a call this hook understands: the CLI's own checks of its input decide
  if (call === null || call.background) return {};
  if (isWaitLoop(call.command)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: WAIT_LOOP_REFUSAL,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: {
        ...(toolInput as Record<string, unknown>),
        command: `${GUARD_LINE}\n${call.command}`,
      },
    },
  };
};

export const bashIdleHook: HookCallback = async (input) =>
  Promise.resolve(
    input.hook_event_name === 'PreToolUse' && input.tool_name === 'Bash'
      ? decideBashCall(input.tool_input)
      : {},
  );

// The hook as RunOptions carries it.
export const bashIdleHooks = (): NonNullable<RunOptions['hooks']> => ({
  PreToolUse: [{ matcher: 'Bash', hooks: [bashIdleHook], timeout: HOOK_TIMEOUT_SECONDS }],
});
