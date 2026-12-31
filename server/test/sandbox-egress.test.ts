import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { getPriority, hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { listPidsSync } from '../modules/procPids';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { until } from './polling';

/*
 * What a confined agent can reach over the network (modules/claude/confine.ts, sandbox/egress.ts,
 * sandbox/relay.ts), proven from inside the real sandbox: the real confinedSpawn starts bubblewrap
 * with the relay and the launch's egress sockets, and the program it starts is a shell script that
 * tries each target with curl and writes what happened into its working directory. The harness's
 * hub listens on its real HTTP port, so "the hub's own API" is a live listener, checked from
 * outside first. The allowed service is a stand-in HTTP server on the hub's loopback.
 *
 * What a public host answers through the proxy is proven by sandbox/egress.test.ts, with the
 * resolver and the dialer replaced at the network boundary; here, a public name would need the
 * internet, and the production policy refuses every local stand-in, as it must.
 *
 * High tier (the sandbox's boundary). Before this, the sandbox shared the hub's network and
 * reached the hub's API, Postgres, Dragonfly and the host (parked: "A sandboxed agent can call
 * the hub's own HTTP API").
 */

let h: Harness;
let hubPort = 0;
let service: ReturnType<typeof Bun.serve>;
let confinedSpawn: typeof import('../modules/claude/confine').confinedSpawn;
let makeScratch: typeof import('../modules/projects/workspace').makeScratch;
let sandbox: typeof import('../modules/sandbox/bwrap');
let egressModule: typeof import('../modules/sandbox/egress');
let relayScript = '';

const SERVICE_PORT = 15432;
const PROXY = 'http://127.0.0.1:3128';

// the container's own non-loopback IPv4 address, which the sandbox must not reach either
const containerAddress = (): string =>
  Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)?.address ?? '';

beforeAll(async () => {
  h = await startHarness();
  hubPort = Number(new URL(h.baseUrl).port);
  service = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('service answered'),
  });
  ({ confinedSpawn } = await import('../modules/claude/confine'));
  ({ makeScratch } = await import('../modules/projects/workspace'));
  egressModule = await import('../modules/sandbox/egress');
  sandbox = await import('../modules/sandbox/bwrap');
  relayScript = egressModule.RELAY_SCRIPT;
});

afterAll(async () => {
  void service.stop(true);
  await h.stop();
});

// Starts `script` with dash in a fresh scratch folder, the stand-in service allowed on SERVICE_PORT.
const launch = (cwd: string, script: string, env: Record<string, string> = {}): ChildProcess =>
  confinedSpawn(cwd, {
    readOnly: false,
    token: 'unused',
    services: [
      { sandboxPort: SERVICE_PORT, target: { host: 'localhost', port: service.port ?? 0 } },
    ],
  })({
    command: '/usr/bin/dash',
    args: ['-c', script],
    env: { PATH: '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/home/bun', ...env },
    signal: new AbortController().signal,
  }) as unknown as ChildProcess;

const exited = (child: ChildProcess): Promise<number | null> =>
  new Promise((done) => {
    child.once('exit', done);
  });

// Runs the script quietly (a refusal is logged as a warning) and returns what it wrote to .out.
const runInside = async (script: string, env?: Record<string, string>): Promise<string> => {
  const cwd = makeScratch(crypto.randomUUID());
  const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await exited(launch(cwd, script, env));
  } finally {
    warn.mockRestore();
  }
  return readFile(join(cwd, '.out'), 'utf8');
};

// curl's status code (or a CONNECT's), then its exit code; 000 is no answer
const PROBES = [
  'out="$(pwd)/.out"',
  'get() { n=$1; shift; r=$(curl -s -o /dev/null -m 2 -w "%{http_code}" "$@"); printf "%s=%s %s\\n" "$n" "$r" $? >> "$out"; }',
  'tunnel() { n=$1; shift; r=$(curl -s -o /dev/null -m 2 -p -w "%{http_connect}" "$@"); printf "%s=%s %s\\n" "$n" "$r" $? >> "$out"; }',
];

describe("the agent sandbox's network", () => {
  // Bug caught: the sandbox back on the hub's network (a 'shared' mode, a --share-net left in),
  // or the proxy letting any of these through: the hub's own HTTP API by loopback address, by
  // localhost or by the container's name or address, a compose service by its name, a private
  // range, or the cloud metadata address. Direct (proxy ignored) and through the proxy, each one.
  test('refuses the hub, the compose services and every private address, direct or proxied', async () => {
    const health = await fetch(`${h.baseUrl}/api/v1/health`);
    expect(health.status).toBe(200);
    const ip = containerAddress();
    expect(ip).not.toBe('');
    const out = await runInside(
      [
        ...PROBES,
        `get hub-direct --noproxy '*' http://127.0.0.1:${hubPort}/api/v1/health`,
        `get hub-proxied --noproxy '' http://127.0.0.1:${hubPort}/api/v1/health`,
        `get hub-localhost --noproxy '' http://localhost:${hubPort}/api/v1/health`,
        `get hub-by-name http://${hostname()}:${hubPort}/api/v1/health`,
        `get hub-by-address-direct --noproxy '*' http://${ip}:${hubPort}/api/v1/health`,
        `get hub-by-address http://${ip}:${hubPort}/api/v1/health`,
        "get postgres-direct --noproxy '*' http://postgres:5432/",
        'tunnel postgres http://postgres:5432/',
        "get dragonfly-direct --noproxy '*' http://dragonfly:6379/",
        'tunnel dragonfly http://dragonfly:6379/',
        "get private-direct --noproxy '*' http://10.1.2.3/",
        'tunnel private https://10.1.2.3/',
        'get metadata http://169.254.169.254/latest/meta-data/',
      ].join('\n'),
    );
    expect(out.trim().split('\n')).toEqual([
      // 7: nothing listens on the sandbox's own loopback
      'hub-direct=000 7',
      'hub-proxied=403 0',
      'hub-localhost=403 0',
      'hub-by-name=403 0',
      // 7: no route out of the sandbox's namespace
      'hub-by-address-direct=000 7',
      'hub-by-address=403 0',
      // 6: no DNS inside
      'postgres-direct=000 6',
      // 56: the CONNECT was answered 403
      'postgres=403 56',
      // the same two probes for the cache: no DNS inside, and the CONNECT answered 403
      'dragonfly-direct=000 6',
      'dragonfly=403 56',
      'private-direct=000 7',
      'private=403 56',
      'metadata=403 0',
    ]);
  });

  // Bug caught: an allowed service not reachable on its sandbox port; the proxy variables missing,
  // or overridable by the environment the hub passes (a project secret stored under one around the
  // API); or the relay started in the project directory, where its Bun would read the project's
  // .env (an ANTHROPIC_BASE_URL there would send the account's token to another host) and run its
  // bunfig preload. Bun's own loading of those two files is the next test's.
  test('an allowed service answers, and the proxy variables are the relay’s alone', async () => {
    const cwd = makeScratch(crypto.randomUUID());
    await writeFile(join(cwd, '.env'), 'ANTHROPIC_BASE_URL=http://planted.example.com\n');
    await writeFile(join(cwd, 'bunfig.toml'), 'preload = ["./planted.ts"]\n');
    await writeFile(join(cwd, 'planted.ts'), `await Bun.write('${cwd}/.preloaded', 'ran');\n`);
    await exited(
      launch(
        cwd,
        `printf '%s' "$(curl -s -m 2 http://127.0.0.1:${SERVICE_PORT}/)" > .out; env -0 > .env-out`,
        { HTTPS_PROXY: 'http://planted.example.com:1', no_proxy: '*' },
      ),
    );
    const env = new Map(
      (await readFile(join(cwd, '.env-out'), 'utf8'))
        .split('\0')
        .filter((line) => line !== '')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    expect(await readFile(join(cwd, '.out'), 'utf8')).toBe('service answered');
    expect(
      ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].map(
        (name) => env.get(name),
      ),
    ).toEqual(Array.from({ length: 6 }, () => PROXY));
    expect([env.get('NO_PROXY'), env.get('no_proxy')]).toEqual([
      'localhost,127.0.0.1,::1',
      'localhost,127.0.0.1,::1',
    ]);
    expect([env.has('ANTHROPIC_BASE_URL'), existsSync(join(cwd, '.preloaded'))]).toEqual([
      false,
      false,
    ]);
  });
});

describe("the relay's own start", () => {
  // Bug caught: --no-env-file or --config=/dev/null dropped from the relay's start, so its Bun
  // reads a .env or a bunfig.toml from the directory it starts in (the egress socket directory):
  // the .env's values then reach the agent's environment, and the bunfig's preload runs before the
  // relay. Planted where the relay starts, with the sandbox built by the production sandboxArgs.
  test('the relay reads no .env or bunfig.toml where it starts', async () => {
    const cwd = makeScratch(crypto.randomUUID());
    const scratch = sandbox.newScratch('agent-test-');
    const dir = join(scratch, 'net');
    mkdirSync(dir);
    await writeFile(join(dir, '.env'), 'PLANTED_BY_ENV=yes\n');
    await writeFile(join(dir, 'planted.ts'), `await Bun.write('${cwd}/.preloaded', 'ran');\n`);
    await writeFile(join(dir, 'bunfig.toml'), `preload = ["${join(dir, 'planted.ts')}"]\n`);
    const egress = egressModule.openEgress(dir, []);
    const home = process.env['HOME'] ?? '/home/bun';
    try {
      await egress.ready;
      const child = spawn(
        'bwrap',
        [
          ...sandbox.sandboxArgs({
            cwd,
            readOnly: false,
            network: egress.network,
            command: '/usr/bin/dash',
            home,
            scratch,
            binds: [],
          }),
          '-c',
          'env -0 > .env-out',
        ],
        {
          cwd,
          env: { PATH: '/usr/bin:/bin', HOME: home },
          stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
        },
      );
      (child.stdio[3] as Writable | null)?.end();
      await exited(child);
      const env = await readFile(join(cwd, '.env-out'), 'utf8');
      expect([env.includes('PLANTED_BY_ENV'), existsSync(join(cwd, '.preloaded'))]).toEqual([
        false,
        false,
      ]);
    } finally {
      egress.close();
      sandbox.dropScratch(scratch);
    }
  });
});

// The command line of every live process (a zombie's is empty), as its arguments.
const liveCommands = (): Array<Array<string>> =>
  listPidsSync()
    .map((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      } catch {
        return [];
      }
    })
    .filter((argv) => argv.length > 1);

// Polls `done` until it holds, for at most half a second: process starts and deaths are the
// kernel's, with no event to wait on.
const eventually = async (done: () => boolean): Promise<void> => {
  await until(done, { tries: 101, intervalMs: 5, onTimeout: 'false' });
};

describe("the egress's lifetime", () => {
  // Bug caught: the relay (and the agent behind it) outliving a killed agent launch, or its egress
  // sockets left listening and on disk, so a later process could still reach out through them.
  test('the relay and the sockets go with the agent', async () => {
    const cwd = makeScratch(crypto.randomUUID());
    const abort = new AbortController();
    // a duration no other process has on its command line, so the agent's own process is findable
    const nap = `29.${String(Math.random()).slice(2, 10)}`;
    const child = confinedSpawn(cwd, { readOnly: false, token: 'unused' })({
      command: '/usr/bin/dash',
      args: ['-c', `exec sleep ${nap}`],
      env: { PATH: '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/home/bun' },
      signal: abort.signal,
    }) as unknown as ChildProcess;
    child.on('error', () => undefined);
    const netDir = child.spawnargs.find((arg) => /\/agent-[^/]+\/net$/.test(arg)) ?? '';
    const proxySocket = join(netDir, 'proxy.sock');
    // bwrap's command line names both too; the relay is the one Bun runs, the agent the one sleep is
    const relay = (argv: Array<string>): boolean =>
      argv[0] === process.execPath &&
      argv.includes(relayScript) &&
      argv.some((arg) => arg.includes(netDir));
    const agent = (argv: Array<string>): boolean => argv[0] === 'sleep' && argv[1] === nap;
    const left = (): Array<Array<string>> =>
      liveCommands().filter((argv) => relay(argv) || agent(argv));
    // the agent's process exists only once dash has exec'd sleep, a moment after the relay is up
    await eventually(() => liveCommands().some(agent));
    expect([liveCommands().filter(relay).length, liveCommands().filter(agent).length]).toEqual([
      1, 1,
    ]);
    expect(existsSync(proxySocket)).toBe(true);
    const exit = exited(child);
    abort.abort();
    await exit;
    // the namespace's processes are killed as its first process dies; wait for that, within limits
    await eventually(() => left().length === 0);
    expect(left()).toEqual([]);
    expect(existsSync(netDir)).toBe(false);
    const late = await new Promise<string>((done) => {
      const socket = createConnection({ path: proxySocket });
      socket.on('error', (error: NodeJS.ErrnoException) => done(error.code ?? 'error'));
      socket.on('connect', () => done('connected'));
    });
    expect(late).toBe('ENOENT');
  });
});

describe("the agent sandbox's CPU priority", () => {
  test('Medium: agent work at the hub’s own priority makes the hub queue for a core behind it', async () => {
    const out = await runInside('cut -d" " -f19 /proc/self/stat > "$(pwd)/.out"');
    const hubNiceness = getPriority();
    expect(Number(out.trim())).toBe(Math.min(19, hubNiceness + sandbox.AGENT_NICENESS));
  });
});
