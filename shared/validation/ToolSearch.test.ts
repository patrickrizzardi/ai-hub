import { describe, expect, test } from 'bun:test';
import { withToolSearch } from './Claude';

describe('ToolSearch in a run', () => {
  // Medium tier. Bug caught: a run holding deferred hub or MCP tools without ToolSearch, whose
  // tools then could never be loaded or called; or a run of built-in tools only given one.
  test.each<{ tools: Array<string>; expected: Array<string> }>([
    {
      tools: ['Read', 'mcp__hub__git_push'],
      expected: ['Read', 'mcp__hub__git_push', 'ToolSearch'],
    },
    { tools: ['Read', 'mcp__docs__search'], expected: ['Read', 'mcp__docs__search', 'ToolSearch'] },
    { tools: ['Read', 'Bash'], expected: ['Read', 'Bash'] },
    {
      tools: ['mcp__hub__git_push', 'ToolSearch'],
      expected: ['mcp__hub__git_push', 'ToolSearch'],
    },
  ])('$tools gets $expected', ({ tools, expected }) => {
    expect(withToolSearch(tools)).toEqual(expected);
  });
});
