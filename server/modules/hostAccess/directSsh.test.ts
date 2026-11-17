import { createHash } from 'node:crypto';
import { chmod, lstat, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, jest, test } from 'bun:test';
import { loadSshdFixtures } from '../../test/sshdFixtures';
import type { SshdFixtures } from '../../test/sshdFixtures';
import { createDirectSsh } from './directSsh';
import type { DirectSshConnector } from './directSsh';
import { sshBinary, sshBinDir } from './sshBinaries';
import { failed, succeeded } from './transport';
import type {
  ConnectAdapter,
  Result,
  RunOptions,
  RunOutput,
  ServerCommand,
  ServerTarget,
  TransportError,
} from './transport';
import { openWorkFolder } from './workFolder';

/*
 * The direct SSH connector against the real sshd test service (compose.test.yml `sshd-test`): every
 * value of the seam, through the real ssh, ssh-agent and ssh-add. High tier (it gates every
 * connection to a user's server). No verdict depends on which of two timers fires first: where two
 * limits meet, the one that must come second is held by a promise the test releases. The longest
 * wait is a run that a 300 ms timeout or a 150 ms abort ends.
 */

let fixtures: SshdFixtures;
let workRoot = '';
let connector: DirectSshConnector | null = null;
// the work folder of the connector connectorWith made last
let connectorRoot = '';

beforeAll(async () => {
  fixtures = await loadSshdFixtures();
  workRoot = await mkdtemp(join(tmpdir(), 'server-access-'));
});

afterEach(async () => {
  await connector?.closeAll();
  connector = null;
});

const connectorWith = (
  key: (target: ServerTarget) => Result<string> | Promise<Result<string>>,
  adapters: ReadonlyArray<ConnectAdapter> = [],
): DirectSshConnector => {
  connectorRoot = join(workRoot, crypto.randomUUID().slice(0, 8));
  connector = createDirectSsh({
    loadPrivateKey: (target) => Promise.resolve(key(target)),
    adapters,
    workFolder: openWorkFolder(connectorRoot),
  });
  return connector;
};

const adminConnector = (): DirectSshConnector =>
  connectorWith(() => succeeded(fixtures.keys.admin));

const run = async (
  server: DirectSshConnector,
  target: ServerTarget,
  command: ServerCommand,
  options: Partial<{ timeoutMs: number; maxBytes: number; signal: AbortSignal }> = {},
): Promise<Result<RunOutput>> =>
  server.run(target, command, {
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

// Resolves once a master of a connection under `within` is running; against a server that never
// answers it stays mid-login.
const masterIsRunning = async (within: string): Promise<void> => {
  while ((await processWith(' -M ', within).catch(() => 0)) === 0) await Bun.sleep(5);
};

// The command line of every process on the machine.
const allCommandLines = async (): Promise<Array<string>> => {
  const lines: Array<string> = [];
  for (const entry of await readdir('/proc')) {
    if (!/^[0-9]+$/.test(entry)) continue;
    lines.push(
      (await readFile(`/proc/${entry}/cmdline`, 'utf8').catch(() => '')).replaceAll('\0', ' '),
    );
  }
  return lines;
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
  test('output that never ends is capped while read; the result says so', async () => {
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

  // Bug caught: the cap off by one (output of exactly maxBytes called truncated, or one byte past it
  // not), the END of the output kept instead of the start (a caller reading the head of a log
  // sees its tail), or the cap applied to stdout only. 'S' marks the first byte; the rest is 'b'.
  test.each<[string, string, { stdout: string; stderr: string; truncated: boolean }]>([
    [
      'stdout of exactly maxBytes',
      `printf S; head -c 999 /dev/zero | tr '\\0' b`,
      { stdout: `S${'b'.repeat(999)}`, stderr: '', truncated: false },
    ],
    [
      'stdout one byte past maxBytes keeps the first maxBytes',
      `printf S; head -c 1000 /dev/zero | tr '\\0' b`,
      { stdout: `S${'b'.repeat(999)}`, stderr: '', truncated: true },
    ],
    [
      'stderr one byte past maxBytes keeps the first maxBytes',
      `printf S >&2; head -c 1000 /dev/zero | tr '\\0' b >&2`,
      { stdout: '', stderr: `S${'b'.repeat(999)}`, truncated: true },
    ],
  ])('%s', async (_name, shell, expected) => {
    const result = await run(adminConnector(), fixtures.target(), { shell }, { maxBytes: 1000 });
    expect(result).toEqual({
      ok: true,
      value: { ...expected, exitCode: expected.truncated ? -1 : 0 },
    });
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

  // Bug caught: a closed port reported as a refusal, or as a success with nothing run.
  test('a closed port is unreachable', async () => {
    const result = await run(adminConnector(), fixtures.target({ port: 1 }), { shell: 'true' });
    expect(errorOf(result).kind).toBe('unreachable');
  });

  // Bug caught: a hung command holding the call forever, or reported as a failure of the server.
  // The connection is made first, so these two end a command that is running, not the opening.
  test('a command past its time is timeout', async () => {
    const server = adminConnector();
    const target = fixtures.target();
    await run(server, target, { shell: 'true' });
    const result = await run(server, target, { shell: 'sleep 5' }, { timeoutMs: 300 });
    expect(errorOf(result)).toEqual({ kind: 'timeout' });
  });

  // Bug caught: an abort that does not stop the command, or is reported as a failure of the server.
  test('an aborted command is cancelled', async () => {
    const server = adminConnector();
    const target = fixtures.target();
    await run(server, target, { shell: 'true' });
    const abort = new AbortController();
    setTimeout(() => {
      abort.abort();
    }, 150);
    const result = await run(server, target, { shell: 'sleep 5' }, { signal: abort.signal });
    expect(errorOf(result)).toEqual({ kind: 'cancelled' });
  });

  // Bug caught: a request that is not usable going to the server anyway, or an empty command that
  // would open an interactive shell on it.
  test.each<[string, ServerCommand, Partial<RunOptions>, 'refused' | 'cancelled']>([
    ['a zero timeout', { shell: 'true' }, { timeoutMs: 0 }, 'refused'],
    ['a negative timeout', { shell: 'true' }, { timeoutMs: -1 }, 'refused'],
    ['a fractional timeout', { shell: 'true' }, { timeoutMs: 1.5 }, 'refused'],
    ['a timeout that is NaN', { shell: 'true' }, { timeoutMs: NaN }, 'refused'],
    ['a zero byte cap', { shell: 'true' }, { maxBytes: 0 }, 'refused'],
    ['a negative byte cap', { shell: 'true' }, { maxBytes: -5 }, 'refused'],
    ['a fractional byte cap', { shell: 'true' }, { maxBytes: 2.5 }, 'refused'],
    ['an empty argv', { argv: [] }, {}, 'refused'],
    ['an empty shell command', { shell: '' }, {}, 'refused'],
    ['a blank shell command', { shell: ' \t\n' }, {}, 'refused'],
    [
      'a signal that is aborted already',
      { shell: 'true' },
      { signal: AbortSignal.abort() },
      'cancelled',
    ],
  ])('%s is answered before anything connects', async (_name, command, options, kind) => {
    const result = await run(adminConnector(), fixtures.target(), command, options);
    expect(errorOf(result).kind).toBe(kind);
    // nothing was made: no connection folder, so no agent and no master
    expect(await readdir(connectorRoot)).toEqual([]);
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

  // Bug caught: two runs on one target share its opening, and the run that opened it ending on its
  // own limit (an abort, a short timeout) ended the other with the same error though that run's own
  // limits had not been reached. The first run's limit is hit while its key is held; the second
  // joins that opening and must open its own. The key is held until the first run has answered, so
  // no clock decides which run's limit comes first.
  test.each<[string, () => Partial<{ timeoutMs: number; signal: AbortSignal }>, TransportError]>([
    [
      'aborted',
      () => {
        const abort = new AbortController();
        setTimeout(() => {
          abort.abort();
        }, 30);
        return { signal: abort.signal };
      },
      { kind: 'cancelled' },
    ],
    ['timed out', () => ({ timeoutMs: 50 }), { kind: 'timeout' }],
  ])(
    "a run that shares another's opening is not ended by that run being %s",
    async (_name, firstLimit, firstError) => {
      let keyLoads = 0;
      let releaseFirstKey = (): void => undefined;
      const firstKeyHeld = new Promise<void>((resolve) => {
        releaseFirstKey = resolve;
      });
      const server = connectorWith(async () => {
        keyLoads += 1;
        if (keyLoads === 1) await firstKeyHeld;
        return succeeded(fixtures.keys.admin);
      });
      const target = fixtures.target();
      const first = run(server, target, { shell: 'true' }, firstLimit());
      const second = run(server, target, { argv: ['echo', 'second'] }, { timeoutMs: 30_000 });
      expect(errorOf(await first)).toEqual(firstError);
      releaseFirstKey();
      const result = await second;
      expect(result.ok && result.value.stdout).toBe('second\n');
    },
  );

  // Bug caught: a run that joins another's opening waits on that opening's limits, not its own: an
  // owner's Stop or the run's own timeout goes unanswered until the slower run's connection is
  // made. The key is held until the second run has answered or 500 ms have passed (a run that waits
  // on the opening never answers), so no clock decides which comes first.
  test.each<[string, () => Partial<{ timeoutMs: number; signal: AbortSignal }>, TransportError]>([
    [
      'aborted',
      () => {
        const abort = new AbortController();
        setTimeout(() => {
          abort.abort();
        }, 30);
        return { signal: abort.signal };
      },
      { kind: 'cancelled' },
    ],
    ['timed out', () => ({ timeoutMs: 50 }), { kind: 'timeout' }],
  ])(
    "a run that joins another's opening is answered when it is %s, before that opening ends",
    async (_name, secondLimit, secondError) => {
      let releaseKey = (): void => undefined;
      const keyHeld = new Promise<void>((resolve) => {
        releaseKey = resolve;
      });
      const server = connectorWith(async () => {
        await keyHeld;
        return succeeded(fixtures.keys.admin);
      });
      const target = fixtures.target();
      const first = run(server, target, { shell: 'true' }, { timeoutMs: 30_000 });
      const second = run(server, target, { shell: 'true' }, secondLimit());
      const stillWaiting = 'still waiting for the opening';
      const answered = await Promise.race([second, Bun.sleep(500).then(() => stillWaiting)]);
      releaseKey();
      expect(typeof answered === 'string' ? answered : errorOf(answered)).toEqual(secondError);
      expect((await first).ok).toBe(true);
    },
  );

  // Bug caught: a job id that is not the hub's own UUID reaching a path on the server.
  test('a detached run with a job id that is not a UUID is refused', async () => {
    const result = await adminConnector().run(
      fixtures.target(),
      { shell: 'true' },
      {
        timeoutMs: 900,
        maxBytes: 100,
        detachedJobId: '../j1',
        signal: new AbortController().signal,
      },
    );
    expect(errorOf(result)).toEqual({
      kind: 'refused',
      detail: 'a detached job id must be a lowercase UUID',
    });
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

describe('adapters (errors)', () => {
  // Bug caught: an adapter's own refusal (the address policy's blockedAddress, a provider outage)
  // turned into another error, or ignored and the connection made anyway.
  test.each<[string, TransportError]>([
    ['blockedAddress', { kind: 'blockedAddress', address: '10.0.0.1' }],
    ['unreachable', { kind: 'unreachable', detail: 'provider down' }],
  ])('an adapter that answers %s is passed through and nothing connects', async (_name, error) => {
    const server = connectorWith(
      () => succeeded(fixtures.keys.admin),
      [
        {
          name: 'fake',
          proxyCommand: () => null,
          ready: () => Promise.resolve(failed(error)),
        },
      ],
    );
    const result = await run(server, fixtures.target({ adapter: 'fake' }), { shell: 'true' });
    expect(errorOf(result)).toEqual(error);
    expect(await readdir(connectorRoot)).toEqual([]);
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
    for (const processId of await readdir('/proc')) {
      if (!/^[0-9]+$/.test(processId)) continue;
      const commandLine = (
        await readFile(`/proc/${processId}/cmdline`, 'utf8').catch(() => '')
      ).replaceAll('\0', ' ');
      expect(commandLine).not.toContain(keyBody);
      if (
        commandLine.includes(agentSocket) &&
        basename(commandLine.split(' ')[0] ?? '') === 'ssh-agent'
      ) {
        agentPid = Number(processId);
      }
    }
    expect(agentPid).toBeGreaterThan(0);

    await server.close(target);
    expect(await lstat(folder).catch(() => null)).toBeNull();
    expect(() => process.kill(agentPid, 0)).toThrow();
  });

  // Bug caught: closeAll (the hub stopping) ends only the connections already made, so one still
  // being made comes up after it with an agent holding the key that nothing will end. closeAll runs
  // while the key is being loaded, so the opening is stopped before it starts a master.
  test('a connection being made when closeAll runs is stopped and leaves nothing behind', async () => {
    const server = connectorWith(async () => {
      await Bun.sleep(100);
      return succeeded(fixtures.keys.admin);
    });
    const pending = run(server, fixtures.target(), { shell: 'true' });
    await server.closeAll();
    expect(errorOf(await pending)).toEqual({ kind: 'cancelled' });
    expect(await readdir(connectorRoot)).toEqual([]);
    expect((await allCommandLines()).filter((line) => line.includes(connectorRoot))).toEqual([]);
  });

  // Bug caught (High tier, the seam): a folder that cannot be removed throwing out of the cleanup of
  // an opening that close ended (run would answer notConfigured, not cancelled), and out of close
  // itself; both never throw. The first connection is held mid-login by a server that never
  // answers, so close always ends an opening (no clock decides whether it is made yet); a made
  // connection is closed after it.
  test('a folder that cannot be removed does not make run or close throw', async () => {
    const root = join(workRoot, 'unremovable-root');
    const realFolder = openWorkFolder(root);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { data: () => undefined },
    });
    try {
      const server = createDirectSsh({
        loadPrivateKey: () => Promise.resolve(succeeded(fixtures.keys.admin)),
        workFolder: {
          path: realFolder.path,
          connectionFolder: () => {
            const folder = realFolder.connectionFolder();
            return {
              path: folder.path,
              remove: () => {
                folder.remove();
                throw new Error('EBUSY');
              },
            };
          },
        },
      });
      connector = server;
      const stuck = fixtures.target({ address: '127.0.0.1', port: silent.port });
      const pending = run(server, stuck, { shell: 'true' }, { timeoutMs: 60_000 });
      await masterIsRunning(realFolder.path);
      await server.close(stuck);
      expect(errorOf(await pending)).toEqual({ kind: 'cancelled' });
      expect(logged).toHaveBeenCalledTimes(1);
      const target = fixtures.target();
      const made = await run(server, target, { shell: 'echo up' });
      expect(made.ok && made.value.stdout).toBe('up\n');
      await server.close(target);
      expect(logged).toHaveBeenCalledTimes(2);
    } finally {
      silent.stop(true);
      logged.mockRestore();
    }
  });

  // Bug caught: a run that joined an opening which closeAll or close then ended took that for
  // another run's limit and opened a new connection, which nothing would end after the hub stopped
  // or the server was closed. Both runs share one slow opening. Also: close or closeAll returning
  // before the opening has ended what it made (the hub exits with an agent holding the key); it is
  // called once the key is given, so the agent and master are being made, and what it leaves is
  // read the moment it returns.
  test.each<[string, (server: DirectSshConnector, target: ServerTarget) => Promise<void>]>([
    ['closeAll', async (server) => server.closeAll()],
    ['close', async (server, target) => server.close(target)],
  ])('runs sharing an opening that %s ends are all cancelled', async (_name, end) => {
    let keyGiven = (): void => undefined;
    const keyIsGiven = new Promise<void>((resolve) => {
      keyGiven = resolve;
    });
    const server = connectorWith(async () => {
      await Bun.sleep(100);
      keyGiven();
      return succeeded(fixtures.keys.admin);
    });
    const target = fixtures.target();
    const first = run(server, target, { shell: 'true' });
    const second = run(server, target, { shell: 'true' });
    await keyIsGiven;
    await end(server, target);
    expect(await readdir(connectorRoot)).toEqual([]);
    expect((await allCommandLines()).filter((line) => line.includes(connectorRoot))).toEqual([]);
    expect(errorOf(await first)).toEqual({ kind: 'cancelled' });
    expect(errorOf(await second)).toEqual({ kind: 'cancelled' });
  });

  // Bug caught (High tier, the hub stopping): close or closeAll waiting for an opening without a
  // limit, so a key store or adapter that never answers hangs the shutdown or the caller of close.
  // The 2 s wait is moved by a fake clock (the clock is not the project's), not waited for; the key
  // store is held until the wait is over, then let go, and the opening must still end what it made.
  test.each<[string, (server: DirectSshConnector, target: ServerTarget) => Promise<void>]>([
    ['closeAll', async (server) => server.closeAll()],
    ['close', async (server, target) => server.close(target)],
  ])('%s does not wait for a stuck opening past its bound', async (_name, end) => {
    let releaseKey = (): void => undefined;
    const keyHeld = new Promise<void>((resolve) => {
      releaseKey = resolve;
    });
    const server = connectorWith(async () => {
      await keyHeld;
      return succeeded(fixtures.keys.admin);
    });
    const target = fixtures.target();
    const pending = run(server, target, { shell: 'true' }, { timeoutMs: 60_000 });
    let ended = false;
    jest.useFakeTimers();
    let ending: Promise<void>;
    try {
      ending = end(server, target).then(() => {
        ended = true;
      });
      jest.advanceTimersByTime(2_000);
    } finally {
      jest.useRealTimers();
    }
    await Promise.race([ending, Bun.sleep(200)]);
    expect(ended).toBe(true);
    releaseKey();
    expect(errorOf(await pending)).toEqual({ kind: 'cancelled' });
    expect(await readdir(connectorRoot)).toEqual([]);
    expect((await allCommandLines()).filter((line) => line.includes(connectorRoot))).toEqual([]);
  });

  // Bug caught (High tier, a key with no owner): close or closeAll only marking an opening whose
  // master is still logging in, so they return with its agent holding the key and its master
  // connecting until the caller's own limit, long after the connection was closed. The server
  // takes the TCP connection and never answers, so the master stays mid-login; what is left is
  // read the moment close returns.
  test.each<[string, (server: DirectSshConnector, target: ServerTarget) => Promise<void>]>([
    ['closeAll', async (server) => server.closeAll()],
    ['close', async (server, target) => server.close(target)],
  ])('%s ends an opening whose master is still logging in', async (_name, end) => {
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { data: () => undefined },
    });
    try {
      const server = adminConnector();
      const target = fixtures.target({ address: '127.0.0.1', port: silent.port });
      const pending = run(server, target, { shell: 'true' }, { timeoutMs: 60_000 });
      await masterIsRunning(connectorRoot);
      await end(server, target);
      expect(await readdir(connectorRoot)).toEqual([]);
      expect((await allCommandLines()).filter((line) => line.includes(connectorRoot))).toEqual([]);
      expect(errorOf(await pending)).toEqual({ kind: 'cancelled' });
    } finally {
      silent.stop(true);
    }
  });

  // Bug caught: a connection that fails leaves its parts behind: an agent still holding the key or
  // a master still logged in, with no connection to end them, after a refused login, a changed host
  // key, an unusable key, or a run that ended while the connection was being made.
  test.each<
    [
      string,
      () => {
        server: DirectSshConnector;
        overrides?: Partial<ServerTarget>;
        options?: Partial<RunOptions>;
      },
    ]
  >([
    ['a refused login', () => ({ server: connectorWith(() => succeeded(fixtures.keys.stranger)) })],
    [
      'a changed host key',
      () => ({ server: adminConnector(), overrides: { hostKey: fixtures.otherHostKey } }),
    ],
    ['a key ssh cannot read', () => ({ server: connectorWith(() => succeeded('not a key')) })],
    [
      'a timeout while connecting',
      () => ({
        server: connectorWith(async () => {
          await Bun.sleep(100);
          return succeeded(fixtures.keys.admin);
        }),
        options: { timeoutMs: 50 },
      }),
    ],
    [
      'an abort while connecting',
      () => {
        const abort = new AbortController();
        return {
          server: connectorWith(() => {
            abort.abort();
            return succeeded(fixtures.keys.admin);
          }),
          options: { signal: abort.signal },
        };
      },
    ],
  ])('%s leaves no folder, agent or master behind', async (_name, make) => {
    const { server, overrides, options } = make();
    const root = connectorRoot;
    const result = await run(server, fixtures.target(overrides), { shell: 'true' }, options);
    expect(result.ok).toBe(false);
    expect(await readdir(root)).toEqual([]);
    expect((await allCommandLines()).filter((line) => line.includes(root))).toEqual([]);
  });

  // Bug caught: a call of ssh that drops one of the options that keep the hub operator's own
  // identity and the server's trust out of it: ssh then offers the keys in the hub user's ~/.ssh
  // (found through the password database, not HOME, so a throwaway HOME cannot show it) to a server
  // that refused the user's key, or accepts an unknown host, or forwards the agent. A stand-in
  // for the ssh program asks the real ssh for its effective configuration (ssh -G) for the very
  // arguments of every call the connector makes, then runs the call.
  test("every ssh call, master and session, is configured to offer no key but the connection's", async () => {
    const standIn = await mkdtemp(join(tmpdir(), 'ssh-stand-in-'));
    const log = join(standIn, 'config.log');
    const realFolder = sshBinDir();
    await writeFile(
      join(standIn, 'ssh'),
      [
        '#!/bin/sh',
        `'${sshBinary('ssh')}' -G "$@" 2>/dev/null | grep -E '^(identityfile|identityagent|batchmode|stricthostkeychecking|clearallforwardings|forwardagent|forwardx11|controlmaster) ' >> '${log}'`,
        `echo '---' >> '${log}'`,
        `exec '${sshBinary('ssh')}' "$@"`,
      ].join('\n'),
    );
    await chmod(join(standIn, 'ssh'), 0o755);
    for (const program of ['ssh-agent', 'ssh-add'] as const) {
      await symlink(sshBinary(program), join(standIn, program));
    }
    Bun.env['HUB_SSH_BIN_DIR'] = standIn;
    try {
      const result = await run(adminConnector(), fixtures.target(), { shell: 'true' });
      expect(result.ok && result.value.exitCode).toBe(0);
    } finally {
      Bun.env['HUB_SSH_BIN_DIR'] = realFolder;
    }
    const calls = (await readFile(log, 'utf8'))
      .split('---\n')
      .filter((call) => call !== '')
      .map((call) => call.trim().split('\n'));
    const masterCalls = calls.filter((call) => call.includes('controlmaster true'));
    const sessionCalls = calls.filter((call) => call.includes('controlmaster false'));
    expect(masterCalls).toHaveLength(1);
    expect(sessionCalls).toHaveLength(1);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call).toContain('identityfile none');
      expect(call.filter((line) => line.startsWith('identityfile '))).toEqual([
        'identityfile none',
      ]);
      for (const line of [
        'batchmode yes',
        'stricthostkeychecking true',
        'clearallforwardings yes',
        'forwardagent no',
        'forwardx11 no',
      ]) {
        expect(call).toContain(line);
      }
    }
    // a session can only use the master: it has no agent of its own to log in with
    expect(sessionCalls[0]).toContain('identityagent none');
  });
});
