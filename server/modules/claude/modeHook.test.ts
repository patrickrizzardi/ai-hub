import { describe, expect, test } from 'bun:test';
import type { HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import { hubTools } from '../../../shared/validation/Claude';
import type { SessionMode } from '../../../shared/validation/Session';
import { modeHook } from './modeHook';

const call = (toolName: string): HookInput => ({
  hook_event_name: 'PreToolUse',
  tool_name: toolName,
  tool_input: {},
  tool_use_id: 'toolu_test',
  session_id: 'session',
  transcript_path: '',
  cwd: '/workspaces/project',
});

const decisionOf = (output: HookJSONOutput): string => {
  if (!('hookSpecificOutput' in output) || output.hookSpecificOutput === undefined) return 'none';
  const specific = output.hookSpecificOutput;
  return 'permissionDecision' in specific ? (specific.permissionDecision ?? 'none') : 'none';
};

const throwing = (): SessionMode => {
  throw new Error('mode unreadable');
};

// 'none' is no decision: the agent's own tool settings decide, as for any session.
const cases: Array<[string, () => SessionMode, string, string]> = [
  ['consult reads', () => 'consult', 'Read', 'none'],
  ['consult greps', () => 'consult', 'Grep', 'none'],
  ['consult globs', () => 'consult', 'Glob', 'none'],
  ['consult runs a command', () => 'consult', 'Bash', 'deny'],
  ['consult writes', () => 'consult', 'Write', 'deny'],
  ['consult edits', () => 'consult', 'Edit', 'deny'],
  ['consult edits a notebook', () => 'consult', 'NotebookEdit', 'deny'],
  ['consult starts a subagent', () => 'consult', 'Agent', 'deny'],
  ['consult starts a task', () => 'consult', 'Task', 'deny'],
  ...hubTools.map((name): [string, () => SessionMode, string, string] => [
    `consult calls ${name}`,
    () => 'consult',
    name,
    'deny',
  ]),
  ['consult calls an unknown tool', () => 'consult', 'SomethingNew', 'deny'],
  ['consult names Read in another case', () => 'consult', 'read', 'deny'],
  // brief shares consult's tool list, so one row each way catches it mapped to the wrong list
  ['brief reads', () => 'brief', 'Read', 'none'],
  ['brief runs a command', () => 'brief', 'Bash', 'deny'],
  // accept adds read_task and accept_task to that list; the rest of its edges are read through a
  // worker's run in server/test/backbrief.test.ts
  ['accept reads', () => 'accept', 'Read', 'none'],
  ['accept updates a card', () => 'accept', 'mcp__hub__update_task', 'deny'],
  ['work runs a command', () => 'work', 'Bash', 'none'],
  ['a mode that cannot be read', throwing, 'Read', 'deny'],
];

describe('the mode hook', () => {
  // High tier (the consultant's read-only guarantee). Bug caught: any tool but Read, Grep and Glob
  // running in a consult session (a write, a command, a subagent, a hub tool that dispatches or
  // consults onward, a tool the list did not foresee), a brief session let run a command before
  // its back brief is approved or kept from reading, an accept session kept from reading or let
  // change its card, a work session restricted, or a hook that fails open when it cannot read the
  // mode.
  test.each(cases)('%s', async (_name, getMode, toolName, expected) => {
    const output = await modeHook(getMode)(call(toolName), 'toolu_test', {
      signal: new AbortController().signal,
    });
    expect(decisionOf(output)).toBe(expected);
  });
});
