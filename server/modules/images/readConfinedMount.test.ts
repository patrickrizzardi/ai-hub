import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfined } from './share';

let root = '';
let worktree = '';
const previous = Bun.env['WORKTREES_ROOT'];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'read-confined-'));
  Bun.env['WORKTREES_ROOT'] = root;
  worktree = join(root, '0f8f7c2e-1a2b-4c3d-8e4f-5a6b7c8d9e0f');
  await mkdir(join(worktree, 'out'), { recursive: true });
  await writeFile(join(worktree, 'out', 'note.txt'), 'hello');
  await writeFile(join(root, 'secret.txt'), 'not yours');
});

afterEach(async () => {
  if (previous === undefined) delete Bun.env['WORKTREES_ROOT'];
  else Bun.env['WORKTREES_ROOT'] = previous;
  await rm(root, { recursive: true, force: true });
});

const read = async (path: string): Promise<string> => {
  const { data } = await readConfined(worktree, undefined, path, { noun: 'file', maxBytes: 1024 });
  return data.toString('utf8');
};

test('a file named by the path the agent sees (/work/repo) is read from the worktree', async () => {
  expect(await read('/work/repo/out/note.txt')).toBe('hello');
});

test('a relative path and the host path still work', async () => {
  expect(await read('out/note.txt')).toBe('hello');
  expect(await read(join(worktree, 'out', 'note.txt'))).toBe('hello');
});

test('a /work/repo path that climbs out of the worktree is refused', async () => {
  await expect(read('/work/repo/../secret.txt')).rejects.toThrow();
});
