import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REACH_SOCKET_INSIDE, REACH_SOCKET_NAME, sandboxArgs } from './bwrap';
import { RELAY_SCRIPT } from './egress';
import { BIG_BODY_BYTES, connectTo, readSlowly, serveBigBody } from './slowReader';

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
  test('Medium: pipes the hub to the loopback port it names, after an ok line', async () => {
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

  test('High: cuts off the tail of a large app response when the app closes while the hub reads slowly', async () => {
    const servers: Array<Server> = [];
    const bigPort = await serveBigBody(servers);
    const { reach } = await startRelay(true);
    const hub = await connectTo({ path: reach });
    hub.write(`${bigPort}\n`);
    const received = await readSlowly(hub);
    for (const server of servers) server.close();
    expect(received).toBe(BIG_BODY_BYTES + 'ok\n'.length);
  });

  test('Medium: answers refused for a closed port and for a line that is no port, and keeps serving', async () => {
    const { reach } = await startRelay(true);
    const closedPort = freePort();
    for (const line of [`${closedPort}\n`, 'abc\n', '0\n', '70000\n', '123456789012\n']) {
      expect((await converse(reach, line)).answer).toBe('refused\n');
    }
    expect((await converse(reach, `${app.port}\n`)).answer).toBe('ok\n');
  });

  test('High: without the flag nothing listens, so a launch that never opted in exposes no socket', async () => {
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

  test('Medium: names the reach socket for the relay only when asked', () => {
    expect(sandboxArgs(spec)).not.toContain(`--reach=${REACH_SOCKET_INSIDE}`);
    expect(sandboxArgs({ ...spec, reachSocket: REACH_SOCKET_INSIDE })).toContain(
      `--reach=${REACH_SOCKET_INSIDE}`,
    );
  });
});
