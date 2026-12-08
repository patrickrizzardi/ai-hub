import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REACH_SOCKET_INSIDE, REACH_SOCKET_NAME, sandboxArgs } from './bwrap';
import { RELAY_SCRIPT } from './egress';

/*
 * The relay's reach listener (relay.ts --reach), run as the plain Bun process it is, without
 * bubblewrap: what it does is plain sockets, and the sandbox around it is proven by
 * server/test/sandbox-egress.test.ts. Medium tier (the hub's way into an agent's sandbox loopback).
 */

const directories: Array<string> = [];
const relays: Array<ChildProcess> = [];
let app: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  app = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('app answered') });
});

afterEach(() => {
  for (const relay of relays.splice(0)) relay.kill('SIGKILL');
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const freePort = (): number => {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port ?? 0;
  void probe.stop(true);
  return port;
};

const startRelay = async (withReach: boolean): Promise<{ directory: string; reach: string }> => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-reach-'));
  directories.push(directory);
  const reach = join(directory, REACH_SOCKET_NAME);
  const relay = spawn(
    process.execPath,
    [
      '--no-env-file',
      '--config=/dev/null',
      RELAY_SCRIPT,
      directory,
      ...(withReach ? [`--reach=${reach}`] : []),
      `${freePort()}=${join(directory, 'proxy.sock')}`,
      '--',
      process.execPath,
      '-e',
      'setTimeout(() => {}, 60000)',
    ],
    // descriptor 3 is the token's in production, which the relay closes
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] },
  );
  relays.push(relay);
  await Bun.sleep(withReach ? 0 : 500);
  if (withReach) {
    const deadline = Date.now() + 5000;
    while (!existsSync(reach) && Date.now() < deadline) await Bun.sleep(20);
  }
  return { directory, reach };
};

const converse = (reach: string, send: string): Promise<{ answer: string; socket: Socket }> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ path: reach });
    let answer = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
      if (answer.includes('\n')) resolve({ answer, socket });
    });
    socket.on('close', () => {
      resolve({ answer, socket });
    });
    socket.write(send);
  });

describe('the relay with --reach', () => {
  // Bug caught: the hub's connection piped to the wrong port, or not at all, so the browser
  // driver could not read an app the agent booted on the sandbox's loopback.
  test('pipes the hub to the loopback port it names, after an ok line', async () => {
    const { reach } = await startRelay(true);
    const { answer, socket } = await converse(reach, `${app.port}\n`);
    expect(answer).toBe('ok\n');
    const body = await new Promise<string>((resolve) => {
      let received = '';
      socket.on('data', (chunk) => {
        received += chunk.toString();
      });
      socket.on('close', () => {
        resolve(received);
      });
      socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    });
    expect(body).toContain('app answered');
  });

  // Bug caught: a closed port answering ok (the driver would then wait on a dead pipe), or the
  // relay dying on a malformed line and taking the sandbox's egress with it.
  test('answers refused for a closed port and for a line that is no port, and keeps serving', async () => {
    const { reach } = await startRelay(true);
    const closedPort = freePort();
    for (const line of [`${closedPort}\n`, 'abc\n', '0\n', '70000\n', '123456789012\n']) {
      expect((await converse(reach, line)).answer).toBe('refused\n');
    }
    expect((await converse(reach, `${app.port}\n`)).answer).toBe('ok\n');
  });

  // Bug caught: the flag making the relay listen when the caller did not ask, so a launch that
  // never opted in would expose a socket.
  test('without the flag nothing listens', async () => {
    const { directory } = await startRelay(false);
    expect(existsSync(join(directory, REACH_SOCKET_NAME))).toBe(false);
  });
});

describe('the sandbox recipe', () => {
  const spec = {
    cwd: '/work',
    readOnly: false,
    network: {
      dir: '/net',
      relay: '/relay.ts',
      proxy: { port: 3128, socket: '/net/proxy.sock' },
      services: [],
    },
    home: '/home/bun',
    scratch: '/scratch',
    binds: [],
    command: '/usr/bin/true',
  };

  // Bug caught: the reach socket missing from the agent's launch, so no drive could reach its app.
  test('names the reach socket for the relay only when asked', () => {
    expect(sandboxArgs(spec)).not.toContain(`--reach=${REACH_SOCKET_INSIDE}`);
    expect(sandboxArgs({ ...spec, reachSocket: REACH_SOCKET_INSIDE })).toContain(
      `--reach=${REACH_SOCKET_INSIDE}`,
    );
  });
});
