import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { globRules } from './globRules';

const previous = Bun.env['WORKTREES_ROOT'];
const worktree = '/tmp/glob-rules-root/0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f';

beforeEach(() => {
  Bun.env['WORKTREES_ROOT'] = '/tmp/glob-rules-root';
});

afterEach(() => {
  if (previous === undefined) delete Bun.env['WORKTREES_ROOT'];
  else Bun.env['WORKTREES_ROOT'] = previous;
});

const marketingRule = {
  id: 1,
  userId: 1,
  name: 'marketing-folder',
  content: 'Never touch marketing/',
  trigger: { by: 'GLOB' as const, globs: ['marketing/**'] },
};

const sentFor = async (cwd: string, filePath: string): Promise<boolean> => {
  const hooks = globRules([marketingRule], cwd, async () => new Set([marketingRule.id]));
  const hook = hooks?.PostToolUse?.[0]?.hooks[0];
  if (hook === undefined) throw new Error('no hook');
  const result = await hook(
    {
      hook_event_name: 'PostToolUse',
      session_id: 's',
      tool_name: 'Edit',
      tool_input: { file_path: filePath },
    } as unknown as HookInput,
    undefined,
    { signal: new AbortController().signal },
  );
  return 'hookSpecificOutput' in result;
};

test('a path the agent sees under /work/repo fires the rule of that worktree file', async () => {
  expect(await sentFor(worktree, '/work/repo/marketing/copy.md')).toBe(true);
});

test('the host path of the worktree still fires it, and a relative path too', async () => {
  expect(await sentFor(worktree, `${worktree}/marketing/copy.md`)).toBe(true);
  expect(await sentFor(worktree, 'marketing/copy.md')).toBe(true);
});

test('a file outside the folder named by /work/repo fires nothing', async () => {
  expect(await sentFor(worktree, '/work/repo/server/a.ts')).toBe(false);
  expect(await sentFor(worktree, '/work/repo/../marketing/copy.md')).toBe(false);
});

test('a shared folder is not remapped', async () => {
  expect(await sentFor('/tmp/glob-rules-projects/3', '/work/repo/marketing/copy.md')).toBe(false);
});
