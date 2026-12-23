import { describe, expect, test } from 'bun:test';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { toolSearchHooks } from './toolSearchHook';

const searchResult = (matches: Array<string>): HookInput =>
  ({
    hook_event_name: 'PostToolUse',
    tool_name: 'ToolSearch',
    tool_input: {},
    tool_response: { matches, query: 'select', total_deferred_tools: 100 },
  }) as unknown as HookInput;

const contextOf = async (hook: ReturnType<typeof toolSearchHooks>, input: HookInput) => {
  const callback = hook.PostToolUse?.[0]?.hooks[0];
  if (callback === undefined) throw new Error('no hook');
  const output = await callback(input, undefined, { signal: new AbortController().signal });
  return 'hookSpecificOutput' in output &&
    output.hookSpecificOutput?.hookEventName === 'PostToolUse'
    ? output.hookSpecificOutput.additionalContext
    : undefined;
};

describe('the ToolSearch hook', () => {
  // Medium tier. Bug caught: the text a tool group shares reaching the agent after its first call,
  // when git_push may already have run, or not at all for a tool loaded by a keyword search.
  test('adds the sections of the tools just loaded, once per section, before any call', async () => {
    const hooks = toolSearchHooks();
    expect(hooks.PostToolUse?.[0]?.matcher).toBe('ToolSearch');
    const first = await contextOf(hooks, searchResult(['mcp__hub__git_push', 'mcp__other__x']));
    expect(first).toStartWith('<git-tools>\n');
    expect(first).toContain('It works only in a project with a GitHub repository');
    expect(await contextOf(hooks, searchResult(['mcp__hub__git_push']))).toBeUndefined();
    const later = await contextOf(hooks, searchResult(['mcp__hub__git_status']));
    expect(later).toContain('A commit is not kept until it is on GitHub');
    expect(later).not.toContain('It works only in a project with a GitHub repository');
  });

  // Medium tier. Bug caught: a search that loads no hub tool, or a response of another shape,
  // adding context or throwing in the hook (a throwing hook lets the CLI run without it).
  test('adds nothing when no hub tool with shared text was loaded', async () => {
    const hooks = toolSearchHooks();
    expect(await contextOf(hooks, searchResult(['mcp__other__x']))).toBeUndefined();
    const odd = { ...searchResult([]), tool_response: 'text' } as unknown as HookInput;
    expect(await contextOf(hooks, odd)).toBeUndefined();
  });
});
