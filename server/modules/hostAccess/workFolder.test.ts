import { mkdtemp, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { openWorkFolder } from './workFolder';

/*
 * High tier (the folder holds live admin sockets). Bug caught: a folder or file another user can
 * read, a folder that is really someone's symlink, a file name that climbs out of the folder.
 */
test('the folder is 0700 and its files 0600; a symlinked folder or a climbing name is refused', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'work-folder-'));
  const folder = openWorkFolder(join(parent, 'f'));
  expect((await stat(folder.path)).mode % 0o1000).toBe(0o700);
  const written = folder.write('known_hosts', 'x');
  expect((await stat(written)).mode % 0o1000).toBe(0o600);
  expect(() => folder.write('../escape', 'x')).toThrow('not a file name');
  await symlink(parent, join(parent, 'link'));
  expect(() => openWorkFolder(join(parent, 'link'))).toThrow('not a folder owned');
});
