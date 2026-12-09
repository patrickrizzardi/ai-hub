import { mkdir, mkdtemp, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'bun:test';
import { providePrograms } from '../../test/nativeSshd';
import { sshBinary } from './sshBinaries';
import { waitForSocket } from './socketWait';
import { sweepOrphans } from './sweepOrphans';

/*
 * High tier (a key held by a process nobody tracks). Bug caught: an agent left by a crashed hub
 * keeps a server's private key after the restart, a master left by it keeps a logged-in connection
 * to a user's server, or the sweep ends a process that is not the hub's (an agent of the user's
 * own) or fails on a folder that does not exist yet.
 */

beforeAll(async () => {
  await providePrograms();
});

test('a leftover agent, master and socket are ended and removed; an agent elsewhere and a missing folder are left alone', async () => {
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
  // a master of the dead hub: ssh with its ControlPath in the folder, waiting on a server that
  // never answers (a listener that says nothing keeps it alive without any sshd)
  const silentServer = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: () => undefined },
  });
  const master = Bun.spawn(
    [
      sshBinary('ssh'),
      ...['-F', '/dev/null', '-M', '-N', '-p', String(silentServer.port)],
      ...['-o', `ControlPath=${join(connection, 'cm')}`, '-o', 'ConnectTimeout=30', '127.0.0.1'],
    ],
    { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' },
  );
  const never = new Promise(() => undefined);
  expect(await waitForSocket(socket, never, 900)).toBe(true);
  expect(await waitForSocket(bystanderSocket, never, 900)).toBe(true);
  await Bun.sleep(5);
  await writeFile(join(hubFolder, 'stray'), 'x');

  expect(await sweepOrphans(hubFolder)).toEqual({ ok: true, value: { ended: 2 } });
  await orphan.exited;
  await master.exited;
  silentServer.stop(true);
  expect(bystander.exitCode).toBeNull();
  expect(await readdir(hubFolder)).toEqual([]);

  bystander.kill('SIGKILL');
  expect(await sweepOrphans(join(root, 'never-made'))).toEqual({ ok: true, value: { ended: 0 } });
});

// High tier (data integrity). Bug caught: the folder's name in the shared temp directory is
// predictable, so another local user can plant a symlink there; a sweep that follows it empties
// whatever folder of the hub's user it points at.
test('a symlink in place of the folder is refused and what it points at is left whole', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sweep-'));
  const victim = join(root, 'victim');
  await mkdir(victim);
  await writeFile(join(victim, 'precious'), 'x');
  const planted = join(root, 'hub');
  await symlink(victim, planted);

  const swept = await sweepOrphans(planted);

  expect(swept.ok).toBe(false);
  expect(!swept.ok && swept.error.kind).toBe('notConfigured');
  expect(await readdir(victim)).toEqual(['precious']);
});
