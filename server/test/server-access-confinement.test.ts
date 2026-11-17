import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confinedSpawn } from '../modules/claude/confine';
import { makeScratch } from '../modules/projects/workspace';
import { loadKey, startAgent } from '../modules/hostAccess/sshAgent';
import type { SshAgent } from '../modules/hostAccess/sshAgent';
import { sshBinary, sshBinDir } from '../modules/hostAccess/sshBinaries';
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
 * Also: the ssh client is not there to run. The image keeps it outside /usr (Dockerfile), because the
 * sandbox mounts /usr; a sandbox that could run it would have a new network client.
 *
 * Bug caught: the ssh programs left under /usr/bin (or on PATH) so every agent can run them; the
 * work folder placed somewhere an agent can see (a project folder, a mounted volume), or the
 * agent's socket reachable through the sandbox's /proc or /tmp.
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
  // the control for the client check below: the hub's own copy of ssh is there to run
  expect(await Bun.file(sshBinary('ssh')).exists()).toBe(true);
  const standIn = join(scratch, 'stand-in');
  await writeFile(
    standIn,
    [
      '#!/bin/sh',
      'out="$(pwd)/out"',
      `test -e '${agent.socket}'; echo "exists: $?" >> "$out"`,
      `ls '${folder.path}' > /dev/null 2>&1; echo "list: $?" >> "$out"`,
      `'${process.execPath}' --no-env-file --config=/dev/null '${connectScript}' '${agent.socket}' > /dev/null 2>&1; echo "connect: $?" >> "$out"`,
      `test -x '${sshBinary('ssh')}'; echo "hub ssh: $?" >> "$out"`,
      `ls '${sshBinDir()}' > /dev/null 2>&1; echo "client folder: $?" >> "$out"`,
      'clients=0; for program in ssh ssh-agent ssh-add scp sftp; do command -v "$program" > /dev/null 2>&1 && clients=$((clients + 1)); done; echo "clients on PATH: $clients" >> "$out"',
      'ssh -V > /dev/null 2>&1; echo "ssh run: $?" >> "$out"',
      'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" " " | grep -c "ssh-agent" >> "$out"; true',
      // DIAG (temporary): what the count above saw. Every process whose comm is exactly
      // `ssh-agent`, plus every one whose cmdline mentions it (the count above is by cmdline)
      'diag="$(pwd)/diag"',
      'echo "pid-ns: $(readlink /proc/self/ns/pid)" >> "$diag"',
      'echo "pid 1 comm: $(cat /proc/1/comm)" >> "$diag"',
      'for proc in /proc/[0-9]*; do',
      '  comm="$(cat "$proc/comm" 2>/dev/null)"',
      '  cmdline="$(tr "\\0" " " < "$proc/cmdline" 2>/dev/null)"',
      '  case "$cmdline" in *ssh-agent*) mentions=1 ;; *) mentions=0 ;; esac',
      '  if [ "$comm" = "ssh-agent" ] || [ "$mentions" = 1 ]; then',
      '    echo "== ${proc#/proc/} comm-is-ssh-agent=$([ "$comm" = "ssh-agent" ] && echo 1 || echo 0) cmdline-mentions=$mentions" >> "$diag"',
      '    grep -E "^(Name|State|PPid|NSpid|NStgid):" "$proc/status" >> "$diag" 2>&1',
      '    echo "cmdline: $cmdline" >> "$diag"',
      '    echo "exe: $(readlink "$proc/exe" 2>&1)" >> "$diag"',
      '  fi',
      'done',
      'true',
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
  if (lines.at(-1) !== '0') {
    console.error(
      `DIAG ssh-agent in the sandbox:\n${await readFile(join(scratch, 'diag'), 'utf8')}`,
    );
  }
  // no such path (test -e: 1), no such folder (ls: 2), no connection (1); the hub's ssh is not
  // there (test -x: 1) nor its folder (ls: 2), no ssh program on PATH (0), `ssh` is not found
  // (127); no ssh-agent process (0)
  expect(lines).toEqual([
    'exists: 1',
    'list: 2',
    'connect: 1',
    'hub ssh: 1',
    'client folder: 2',
    'clients on PATH: 0',
    'ssh run: 127',
    '0',
  ]);
});
