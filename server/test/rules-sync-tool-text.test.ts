import { expect, test } from 'bun:test';
import { writeRuleTool } from '../modules/claude/tools/writeLibrary';
import type { HubOps } from '../modules/claude/tools/contract';

// Bug caught: an agent that proposes a project rule is never told the hub mirrors it into the
// repository's .claude/rules (so it edits that folder by hand, and the next sync reads a conflict).
// Tier: Medium (text agents read, the sync's contract).
test('the write_rule description tells the agent how project rules sync with .claude/rules', () => {
  const { description } = writeRuleTool({} as HubOps);
  expect(description).toContain('writes a project rule to the project');
  expect(description).toContain('.claude/rules/');
  expect(description).toContain('pull request');
  expect(description).toContain(
    'a request to merge it into the base branch for a project with no GitHub repository',
  );
  expect(description).toContain('imports rules found in that folder');
  expect(description).toContain('Never edit .claude/rules yourself');
});
