import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeNewFile } from './placeFile';

const BYTES = new TextEncoder().encode('fetched');

let root: string;
// a folder outside the sandbox root, standing for anywhere the hub can write
let outside: string;

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), 'place-file-'));
  root = join(base, 'tmp');
  outside = join(base, 'hub');
  await mkdir(root);
  await mkdir(outside);
});

afterEach(async () => {
  await rm(join(root, '..'), { recursive: true, force: true });
});

// High tier (untrusted input: the agent writes the folder). Bug caught: a hub write that follows a
// symlink the agent planted, landing outside its sandbox with the hub's rights.
describe('placeNewFile', () => {
  test('writes a new file, making the folders', async () => {
    await placeNewFile(root, ['ssh-fetch', 'id'], 'shot.png', BYTES);
    expect(await readFile(join(root, 'ssh-fetch', 'id', 'shot.png'), 'utf8')).toBe('fetched');
  });

  test.each([
    {
      name: 'a folder is a symlink out of the sandbox',
      plant: async () => symlink(outside, join(root, 'ssh-fetch')),
    },
    {
      name: 'the file is a symlink to a file out of the sandbox',
      plant: async () => {
        await writeFile(join(outside, 'target'), 'hub');
        await mkdir(join(root, 'ssh-fetch', 'id'), { recursive: true });
        await symlink(join(outside, 'target'), join(root, 'ssh-fetch', 'id', 'shot.png'));
      },
    },
  ])('refuses, writing nothing outside, when $name', async ({ plant }) => {
    await plant();
    await expect(placeNewFile(root, ['ssh-fetch', 'id'], 'shot.png', BYTES)).rejects.toThrow();
    expect((await readdir(outside)).filter((entry) => entry !== 'target')).toEqual([]);
    expect(await readFile(join(outside, 'target'), 'utf8').catch(() => 'hub')).toBe('hub');
  });

  test('refuses a part that is not one plain path part', async () => {
    await expect(placeNewFile(root, ['..'], 'x', BYTES)).rejects.toThrow(/plain path part/);
  });
});
