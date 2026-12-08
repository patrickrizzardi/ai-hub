import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dialReach } from './reach';

/*
 * dialReach (reach.ts) against a socket that answers as the sandbox's relay does (sandbox/relay.ts,
 * proven in sandbox/relayReach.test.ts). Medium tier: the hub's way into an agent's sandbox.
 */

const directories: Array<string> = [];
const servers: Array<Server> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const relayStandIn = async (answer: string): Promise<string> => {
  const directory = mkdtempSync(join(tmpdir(), 'reach-'));
  directories.push(directory);
  const path = join(directory, 'reach.sock');
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (chunk) => socket.write(`${answer}${chunk.toString().trim()} wanted\n`));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ path }, resolve));
  return path;
};

describe('dialReach', () => {
  // Bug caught: the port line not sent, or bytes sent after "ok" in the same chunk lost.
  test('sends the port and hands back the connection after ok', async () => {
    const path = await relayStandIn('ok\n');
    const socket = await dialReach(path, 3456);
    const received = await new Promise<string>((resolve) => {
      socket.once('data', (chunk) => resolve(chunk.toString()));
      socket.resume();
    });
    expect(received).toBe('3456 wanted\n');
    socket.destroy();
  });

  // Bug caught: a refusal taken for a connection, so the browser waits on a dead pipe.
  test('rejects naming the port when the relay refuses', async () => {
    const path = await relayStandIn('refused\n');
    await expect(dialReach(path, 3456)).rejects.toThrow('Nothing listens on port 3456');
  });

  // Bug caught: a missing socket (no live run) hanging rather than rejecting with a cause.
  test('rejects when the socket is not there', async () => {
    await expect(dialReach('/nonexistent/reach.sock', 1)).rejects.toThrow('could not be reached');
  });
});
