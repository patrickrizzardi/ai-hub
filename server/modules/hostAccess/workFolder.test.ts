import { mkdtemp, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { openWorkFolder } from './workFolder';

/*
 * High tier (the folders hold live sockets: a loaded key, an open connection). Bug caught: a
 * folder another user can enter, one that is really someone's symlink, a connection folder that
 * outlives its removal.
 */
test('the root and each connection folder are 0700; a symlinked root is refused', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'work-folder-'));
  const root = openWorkFolder(join(parent, 'f'));
  expect((await stat(root.path)).mode % 0o1000).toBe(0o700);
  const connection = root.connectionFolder();
  expect((await stat(connection.path)).mode % 0o1000).toBe(0o700);
  connection.remove();
  expect(await stat(connection.path).catch(() => null)).toBeNull();
  await symlink(parent, join(parent, 'link'));
  expect(() => openWorkFolder(join(parent, 'link'))).toThrow('not a folder owned');
});
