import { afterEach, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { hubPathOf, SANDBOX_WORKTREE, sandboxCwdOf, sandboxPathOf } from './worktreeMount';

const previous = Bun.env['WORKTREES_ROOT'];
const worktree = '/tmp/worktree-mount-root/0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const sharedFolder = '/tmp/worktree-mount-projects/3';

beforeEach(() => {
  Bun.env['WORKTREES_ROOT'] = '/tmp/worktree-mount-root';
});

afterEach(() => {
  if (previous === undefined) delete Bun.env['WORKTREES_ROOT'];
  else Bun.env['WORKTREES_ROOT'] = previous;
});

test('a worktree appears at /work/repo inside, anything else at its own path', () => {
  expect(sandboxCwdOf(worktree)).toBe(SANDBOX_WORKTREE);
  expect(sandboxCwdOf(sharedFolder)).toBe(sharedFolder);
});

test('a path under /work/repo is the same file under the host worktree', () => {
  expect(hubPathOf(worktree, '/work/repo')).toBe(worktree);
  expect(hubPathOf(worktree, '/work/repo/server/a.ts')).toBe(join(worktree, 'server/a.ts'));
});

test('a path that climbs out of /work/repo is not mapped into the worktree', () => {
  expect(hubPathOf(worktree, '/work/repo/../elsewhere/a.ts')).toBe('/work/repo/../elsewhere/a.ts');
  expect(hubPathOf(worktree, '/work/repository/a.ts')).toBe('/work/repository/a.ts');
});

test('relative paths, other absolute paths and non-worktree folders pass through', () => {
  expect(hubPathOf(worktree, 'server/a.ts')).toBe('server/a.ts');
  expect(hubPathOf(worktree, '/tmp/x.png')).toBe('/tmp/x.png');
  expect(hubPathOf(sharedFolder, '/work/repo/a.ts')).toBe('/work/repo/a.ts');
});

test('a host worktree path is shown to the agent as its /work/repo path', () => {
  expect(sandboxPathOf(worktree, worktree)).toBe(SANDBOX_WORKTREE);
  expect(sandboxPathOf(worktree, join(worktree, 'a/b.ts'))).toBe('/work/repo/a/b.ts');
  expect(sandboxPathOf(worktree, '/tmp/other.ts')).toBe('/tmp/other.ts');
  expect(sandboxPathOf(sharedFolder, join(sharedFolder, 'a.ts'))).toBe(join(sharedFolder, 'a.ts'));
});
