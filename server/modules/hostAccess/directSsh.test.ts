import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { loadSshdFixtures } from '../../test/sshdFixtures';
import type { SshdFixtures } from '../../test/sshdFixtures';
import { createDirectSsh } from './directSsh';
import type { DirectSshConnector } from './directSsh';
import { failed, succeeded } from './transport';
import type {
  ConnectAdapter,
  Result,
  RunOutput,
  ServerCommand,
  ServerTarget,
  TransportError,
} from './transport';
import { openWorkFolder } from './workFolder';

/*
 * The direct SSH connector against the real sshd test service (compose.test.yml `sshd-test`): every
 * value of the seam, through the real ssh, ssh-agent and ssh-add. High tier (it gates every
 * connection to a user's server). Nothing here waits on a clock: the longest wait is a run that a
 * 300 ms timeout or a 150 ms abort ends.
 */

let fixtures: SshdFixtures;
let workRoot = '';
let connector: DirectSshConnector | null = null;

beforeAll(async () => {
  fixtures = await loadSshdFixtures();
  workRoot = await mkdtemp(join(tmpdir(), 'server-access-'));
});

afterEach(async () => {
  await connector?.closeAll();
  connector = null;
});

const connectorWith = (
  key: (target: ServerTarget) => Result<string>,
  adapters: ReadonlyArray<ConnectAdapter> = [],
): DirectSshConnector => {
  connector = createDirectSsh({
    loadPrivateKey: (target) => Promise.resolve(key(target)),
    adapters,
    workFolder: openWorkFolder(join(workRoot, crypto.randomUUID().slice(0, 8))),
  });
  return connector;
};

const adminConnector = (): DirectSshConnector =>
  connectorWith(() => succeeded(fixtures.keys.admin));

const run = async (
  server: DirectSshConnector,
  target: ServerTarget,
  cmd: ServerCommand,
  options: Partial<{ timeoutMs: number; maxBytes: number; signal: AbortSignal }> = {},
): Promise<Result<RunOutput>> =>
  server.run(target, cmd, {
    timeoutMs: 900,
    maxBytes: 10_000,
    signal: new AbortController().signal,
    ...options,
  });

const errorOf = (result: Result<RunOutput>): TransportError | { kind: 'ok' } =>
  result.ok ? { kind: 'ok' } : result.error;

// The pid of the process whose command line holds the connection's agent or master marker.
const processWith = async (marker: string, within = workRoot): Promise<number> => {
  for (const entry of await readdir('/proc')) {
    if (!/^[0-9]+$/.test(entry)) continue;
    const commandLine = (
      await readFile(`/proc/${entry}/cmdline`, 'utf8').catch(() => '')
    ).replaceAll('\0', ' ');
    if (
      basename(commandLine.split(' ')[0] ?? '') === 'ssh' &&
      commandLine.includes(marker) &&
      commandLine.includes(within)
    ) {
      return Number(entry);
    }
  }
  throw new Error(`no ssh process with ${marker} under ${within}`);
};

const killMaster = (pid: number): void => {
  process.kill(pid, 'SIGKILL');
};

// The SHA256 fingerprint of a public key line, as ssh prints it.
const fingerprintOf = (line: string): string =>
  `SHA256:${createHash('sha256')
    .update(Buffer.from(line.split(' ')[1] ?? '', 'base64'))
    .digest('base64')
    .replace(/=+$/, '')}`;

describe('what a run returns', () => {
  // Bug caught: the command's exit code, stdout or stderr lost or swapped, or an argv word run as
  // shell syntax on the server.
  test('success carries the exit code, stdout and stderr; argv words stay words', async () => {
    const server = adminConnector();
    const target = fixtures.target();
    expect(await run(server, target, { shell: 'echo out; echo err >&2; exit 3' })).toEqual({
      ok: true,
      value: { exitCode: 3, stdout: 'out\n', stderr: 'err\n', truncated: false },
    });
    const quoted = await run(server, target, { argv: ['printf', '%s|%s', 'a b; id', "c'd"] });
    expect(quoted.ok && quoted.value.stdout).toBe("a b; id|c'd");
  });

  // Bug caught: a runaway command filling the hub's memory, or reported as a normal result.
  test('output is capped while read; the result says so', async () => {
    const result = await run(
      adminConnector(),
      fixtures.target(),
      { shell: 'yes' },
      { maxBytes: 1000 },
    );
    expect(result.ok && result.value.truncated).toBe(true);
    expect(result.ok && result.value.stdout.length).toBe(1000);
    expect(result.ok && result.value.exitCode).toBe(-1);
  });

  // Bug caught: the observe key running anything but a probe (the forced command on the server is
  // the boundary, and the connector must carry its refusal as the command's own result).
  test("the observe user's forced command refuses a non-probe command", async () => {
    const server = connectorWith(() => succeeded(fixtures.keys.observe));
    const target = fixtures.target({ sshUser: fixtures.users.observe });
    const probe = await run(server, target, { shell: 'probe hello' });
    expect(probe.ok && probe.value.stdout).toBe('hello from probe\n');
    for (const shell of ['cat /etc/passwd', 'probe hello; id', 'probe ../../bin/sh']) {
      const refusedRun = await run(server, target, { shell });
      expect(refusedRun.ok && refusedRun.value.exitCode).toBe(126);
      expect(refusedRun.ok && refusedRun.value.stdout).toBe('');
      expect(refusedRun.ok && refusedRun.value.stderr).toContain('refused');
    }
  });
});

describe('the errors a run returns', () => {
  // Bug caught: a key sshd does not know reported as unreachable (the caller retries forever).
  test('a key the server does not know is refused', async () => {
    const server = connectorWith(() => succeeded(fixtures.keys.stranger));
    expect(errorOf(await run(server, fixtures.target(), { shell: 'true' })).kind).toBe('refused');
  });

  // Bug caught: sshd's own deny (an account it does not allow, though the key is right) read as a
  // different failure than a refusal.
  test('an account sshd denies is refused', async () => {
    const result = await run(
      adminConnector(),
      fixtures.target({ sshUser: fixtures.users.denied }),
      {
        shell: 'true',
      },
    );
    expect(errorOf(result).kind).toBe('refused');
  });

  // Bug caught: a server with another key (a man in the middle) accepted, or reported without the
  // fingerprint the person needs to compare.
  test('a host key other than the pinned one is hostKeyChanged with the fingerprint presented', async () => {
    const result = await run(
      adminConnector(),
      fixtures.target({ hostKey: fixtures.otherHostKey }),
      {
        shell: 'true',
      },
    );
    expect(errorOf(result)).toEqual({
      kind: 'hostKeyChanged',
      fingerprint: fingerprintOf(fixtures.hostKey),
    });
  });

  test('a closed port is unreachable', async () => {
    const result = await run(adminConnector(), fixtures.target({ port: 1 }), { shell: 'true' });
    expect(errorOf(result).kind).toBe('unreachable');
  });

  // Bug caught: a hung command holding the call forever, or reported as a failure of the server.
  test('a run past its time is timeout', async () => {
    const result = await run(
      adminConnector(),
      fixtures.target(),
      { shell: 'sleep 5' },
      { timeoutMs: 300 },
    );
    expect(errorOf(result)).toEqual({ kind: 'timeout' });
  });

  test('an aborted run is cancelled', async () => {
    const abort = new AbortController();
    setTimeout(() => {
      abort.abort();
    }, 150);
    const result = await run(
      adminConnector(),
      fixtures.target(),
      { shell: 'sleep 5' },
      { signal: abort.signal },
    );
    expect(errorOf(result)).toEqual({ kind: 'cancelled' });
  });

  // Bug caught: unusable config running anyway, or reported as a server fault.
  test.each<[string, () => DirectSshConnector, Partial<ServerTarget>]>([
    ['a bad address', adminConnector, { address: '-oProxyCommand=id' }],
    ['a key ssh cannot read', () => connectorWith(() => succeeded('not a key')), {}],
    [
      'a key the store could not give',
      () => connectorWith(() => failed({ kind: 'notConfigured', detail: 'no key stored' })),
      {},
    ],
    ['an adapter that is not registered', adminConnector, { adapter: 'nobody' }],
    ['a host key not pinned yet', adminConnector, { hostKey: null }],
    [
      'a key store that throws',
      () =>
        connectorWith(() => {
          throw new Error('database down');
        }),
      {},
    ],
  ])('%s is notConfigured', async (_name, make, overrides) => {
    const result = await run(make(), fixtures.target(overrides), { shell: 'true' });
    expect(errorOf(result).kind).toBe('notConfigured');
  });

  // Bug caught: two runs on one target share its opening, and the one that opened it being
  // aborted ended the other with `cancelled` though nobody had cancelled it.
  test("a run that shares another's opening is not ended by that run's abort", async () => {
    const aborted = new AbortController();
    // the first run is aborted while its connection is being made, the second is still waiting for it
    const server = connectorWith(() => {
      aborted.abort();
      return succeeded(fixtures.keys.admin);
    });
    const target = fixtures.target();
    const first = run(server, target, { shell: 'true' }, { signal: aborted.signal });
    const second = run(server, target, { argv: ['echo', 'second'] });
    aborted.abort();
    expect(errorOf(await first)).toEqual({ kind: 'cancelled' });
    const result = await second;
    expect(result.ok && result.value.stdout).toBe('second\n');
  });

  // Bug caught: detached runs silently run attached.
  test('a detached run is refused until it is built', async () => {
    const result = await adminConnector().run(
      fixtures.target(),
      { shell: 'true' },
      { timeoutMs: 900, maxBytes: 100, detachedJobId: 'j1', signal: new AbortController().signal },
    );
    expect(errorOf(result)).toEqual({ kind: 'refused', detail: 'detached runs are not built yet' });
  });
});

describe('adapters', () => {
  const adapter = (
    ready: Awaited<ReturnType<ConnectAdapter['ready']>>,
    proxy: Array<string> | null,
  ): ConnectAdapter => ({
    name: 'fake',
    proxyCommand: () => proxy,
    ready: () => Promise.resolve(ready),
  });

  // Bug caught: a connection made without the login an adapter asked for.
  test('a challenge is loginRequired and nothing connects', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const server = connectorWith(
      () => succeeded(fixtures.keys.admin),
      [adapter(succeeded({ kind: 'challenge', url: 'https://login.example/x', expiresAt }), null)],
    );
    const result = await run(server, fixtures.target({ adapter: 'fake' }), { shell: 'true' });
    expect(errorOf(result)).toEqual({
      kind: 'loginRequired',
      url: 'https://login.example/x',
      expiresAt,
    });
  });

  // Bug caught: an adapter's proxy command ignored (the connection goes direct around it).
  test("an adapter's proxy command is what ssh connects through", async () => {
    const server = connectorWith(
      () => succeeded(fixtures.keys.admin),
      [adapter(succeeded({ kind: 'ready' }), ['false'])],
    );
    const result = await run(server, fixtures.target({ adapter: 'fake' }), { shell: 'true' });
    expect(errorOf(result).kind).toBe('unreachable');
  });
});

describe('the connection', () => {
  // Bug caught: the exit-255 ambiguity: a command that itself exits 255 reported as a lost
  // connection, or a dropped connection reported as the command's 255.
  test("255 is the command's while the master is up, and unreachable once the connection is gone", async () => {
    const server = adminConnector();
    const target = fixtures.target();
    const own = await run(server, target, { shell: 'exit 255' });
    expect(own.ok && own.value.exitCode).toBe(255);
    killMaster(await processWith(' -M '));
    const dropped = await run(server, target, { shell: 'true' });
    expect(errorOf(dropped)).toEqual({ kind: 'unreachable', detail: 'connection lost' });
    const again = await run(server, target, { shell: 'echo back' });
    expect(again.ok && again.value.stdout).toBe('back\n');
  });

  // Bug caught: a key on disk or on a command line at any point; an agent or its socket left
  // running after the connection ends.
  test('the key is in no file and no argv, and the agent and its sockets go with the connection', async () => {
    const root = join(workRoot, 'own-root');
    const server = createDirectSsh({
      loadPrivateKey: () => Promise.resolve(succeeded(fixtures.keys.admin)),
      workFolder: openWorkFolder(root),
    });
    connector = server;
    const target = fixtures.target();
    await run(server, target, { shell: 'true' });
    const [connectionName] = await readdir(root);
    const folder = join(root, connectionName ?? '');
    const entries = await readdir(folder);
    expect(entries.sort()).toEqual(['agent.sock', 'cm']);
    for (const entry of entries) expect((await lstat(join(folder, entry))).isSocket()).toBe(true);

    const keyBody = fixtures.keys.admin.split('\n')[1] ?? '';
    const agentSocket = join(folder, 'agent.sock');
    let agentPid = 0;
    for (const process_ of await readdir('/proc')) {
      if (!/^[0-9]+$/.test(process_)) continue;
      const commandLine = (
        await readFile(`/proc/${process_}/cmdline`, 'utf8').catch(() => '')
      ).replaceAll('\0', ' ');
      expect(commandLine).not.toContain(keyBody);
      if (
        commandLine.includes(agentSocket) &&
        basename(commandLine.split(' ')[0] ?? '') === 'ssh-agent'
      ) {
        agentPid = Number(process_);
      }
    }
    expect(agentPid).toBeGreaterThan(0);

    await server.close(target);
    expect(await lstat(folder).catch(() => null)).toBeNull();
    expect(() => process.kill(agentPid, 0)).toThrow();
  });
});
