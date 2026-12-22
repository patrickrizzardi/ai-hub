import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const sentForCall = async (cwd: string, toolName: string, toolInput: object): Promise<boolean> => {
  const hooks = globRules([marketingRule], cwd, async () => new Set([marketingRule.id]));
  const hook = hooks?.PostToolUse?.[0]?.hooks[0];
  if (hook === undefined) throw new Error('no hook');
  const result = await hook(
    {
      hook_event_name: 'PostToolUse',
      session_id: 's',
      tool_name: toolName,
      tool_input: toolInput,
    } as unknown as HookInput,
    undefined,
    { signal: new AbortController().signal },
  );
  return 'hookSpecificOutput' in result;
};

const sentFor = (cwd: string, filePath: string): Promise<boolean> =>
  sentForCall(cwd, 'Edit', { file_path: filePath });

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

test.each([
  ['sed on a file of the rule', 'sed -i s/a/b/ marketing/copy.md', true],
  ['a redirect with no space before the file', 'printf hi >marketing/copy.md', true],
  ['a file no glob matches', 'sed -i s/a/b/ server/a.ts', false],
  ['a file of the rule that does not exist', 'cat marketing/missing.md', false],
  ['a word whose parent is a file, not a directory', 'cat marketing/copy.md/x', false],
  ['a word longer than 255 characters', `echo ${'a'.repeat(300)}`, false],
])('Medium: GLOB rule not sent for a Bash-made edit: %s', async (_case, command, sent) => {
  const projectFolder = mkdtempSync(join(tmpdir(), 'glob-rules-bash-'));
  mkdirSync(join(projectFolder, 'marketing'));
  mkdirSync(join(projectFolder, 'server'));
  writeFileSync(join(projectFolder, 'marketing', 'copy.md'), 'copy');
  writeFileSync(join(projectFolder, 'server', 'a.ts'), 'a');
  expect(await sentForCall(projectFolder, 'Bash', { command })).toBe(sent);
});

test('Medium: GLOB hook not registered for Bash, so a Bash-made edit never reaches it', () => {
  const matcher = globRules([marketingRule], worktree, async () => new Set())?.PostToolUse?.[0]
    ?.matcher;
  expect(matcher?.split('|').sort()).toEqual(['Bash', 'Edit', 'Read', 'Write']);
});
