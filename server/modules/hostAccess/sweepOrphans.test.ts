import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { sshBinary } from './sshBinaries';
import { waitForSocket } from './socketWait';
import { sweepOrphans } from './sweepOrphans';

/*
 * High tier (a key held by a process nobody tracks). Bug caught: an agent left by a crashed hub
 * keeps a server's private key after the restart, or the sweep ends a process that is not the
 * hub's (an agent of the user's own) or fails on a folder that does not exist yet.
 */

test('a leftover agent and its socket are ended and removed; an agent elsewhere and a missing folder are left alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sweep-'));
  const hubFolder = join(root, 'hub');
  const connection = join(hubFolder, 'c-leftover');
  await mkdir(connection, { recursive: true });
  const socket = join(connection, 'agent.sock');
  const orphan = Bun.spawn([sshBinary('ssh-agent'), '-D', '-a', socket], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const bystanderSocket = join(root, 'bystander.sock');
  const bystander = Bun.spawn([sshBinary('ssh-agent'), '-D', '-a', bystanderSocket], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const never = new Promise(() => undefined);
  expect(await waitForSocket(socket, never, 900)).toBe(true);
  expect(await waitForSocket(bystanderSocket, never, 900)).toBe(true);
  await Bun.sleep(5);
  await writeFile(join(hubFolder, 'stray'), 'x');

  expect(await sweepOrphans(hubFolder)).toEqual({ ok: true, value: { ended: 1 } });
  await orphan.exited;
  expect(bystander.exitCode).toBeNull();
  expect(await readdir(hubFolder)).toEqual([]);

  bystander.kill('SIGKILL');
  expect(await sweepOrphans(join(root, 'never-made'))).toEqual({ ok: true, value: { ended: 0 } });
});
