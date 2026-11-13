import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confinedSpawn } from '../modules/claude/confine';
import { makeScratch } from '../modules/projects/workspace';
import { loadKey, startAgent } from '../modules/hostAccess/sshAgent';
import type { SshAgent } from '../modules/hostAccess/sshAgent';
import { openWorkFolder } from '../modules/hostAccess/workFolder';
import type { ConnectionFolder } from '../modules/hostAccess/workFolder';
import { loadSshdFixtures } from './sshdFixtures';

/*
 * An agent's confined Bash cannot reach a connection's ssh-agent socket. High tier (the boundary
 * that keeps a server's private key from the agents that work next to it). The stand-in for the CLI
 * is a shell script run by the real sandbox (modules/claude/confine.ts), as in
 * worktree-sandbox.test.ts: it looks for the socket, lists the hub-only folder, tries to connect to
 * the socket and looks for the agent process. The same connection attempt outside the sandbox must
 * succeed, or "cannot reach" would prove nothing.
 *
 * Bug caught: the work folder placed somewhere an agent can see (a project folder, a mounted
 * volume), or the agent's socket reachable through the sandbox's /proc or /tmp.
 */

let agent: SshAgent;
let folder: ConnectionFolder;
let scratch = '';
let connectScript = '';

beforeAll(async () => {
  const fixtures = await loadSshdFixtures();
  folder = openWorkFolder(
    join(await mkdtemp(join(tmpdir(), 'confine-')), 'root'),
  ).connectionFolder();
  const started = await startAgent(folder.path);
  if (!started.ok) throw new Error(`agent: ${JSON.stringify(started.error)}`);
  agent = started.value;
  const loaded = await loadKey(agent, fixtures.keys.admin);
  if (!loaded.ok) throw new Error(`key: ${JSON.stringify(loaded.error)}`);
  Bun.env['PROJECTS_ROOT'] = await mkdtemp(join(tmpdir(), 'projects-'));
  scratch = makeScratch(crypto.randomUUID());
  connectScript = join(scratch, 'connect.ts');
  await writeFile(
    connectScript,
    [
      'Bun.connect({',
      '  unix: process.argv[2] ?? "",',
      '  socket: { open(socket) { socket.end(); process.exit(0); }, data() {} },',
      '}).catch(() => process.exit(1));',
    ].join('\n'),
  );
});

afterAll(async () => {
  await agent.stop();
  folder.remove();
});

const connectOutside = async (): Promise<number> =>
  Bun.spawn(
    [process.execPath, '--no-env-file', '--config=/dev/null', connectScript, agent.socket],
    {
      stdout: 'ignore',
      stderr: 'ignore',
    },
  ).exited;

test('the socket answers outside the sandbox and is out of reach inside it', async () => {
  expect(await connectOutside()).toBe(0);
  const standIn = join(scratch, 'stand-in');
  await writeFile(
    standIn,
    [
      '#!/bin/sh',
      'out="$(pwd)/out"',
      `test -e '${agent.socket}'; echo "exists: $?" >> "$out"`,
      `ls '${folder.path}' > /dev/null 2>&1; echo "list: $?" >> "$out"`,
      `'${process.execPath}' --no-env-file --config=/dev/null '${connectScript}' '${agent.socket}' > /dev/null 2>&1; echo "connect: $?" >> "$out"`,
      'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" " " | grep -c "ssh-agent" >> "$out"; true',
    ].join('\n'),
  );
  await chmod(standIn, 0o755);
  const child = confinedSpawn(scratch, { readOnly: false, token: 'unused' })({
    command: standIn,
    args: [],
    cwd: scratch,
    env: { PATH: Bun.env['PATH'] ?? '', HOME: join(scratch, 'home') },
    signal: new AbortController().signal,
  });
  await new Promise((resolve) => child.on('exit', resolve));
  const lines = (await readFile(join(scratch, 'out'), 'utf8')).trim().split('\n');
  // no such path (test -e: 1), no such folder (ls: 2), no connection (1), no ssh-agent process (0)
  expect(lines).toEqual(['exists: 1', 'list: 2', 'connect: 1', '0']);
});
