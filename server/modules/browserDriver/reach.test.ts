import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dialReach } from './reach';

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
  test('Medium: sends the port and hands back the connection after ok, with bytes that followed it', async () => {
    const path = await relayStandIn('ok\n');
    const socket = await dialReach(path, 3456);
    const received = await new Promise<string>((resolve) => {
      socket.once('data', (chunk) => resolve(chunk.toString()));
      socket.resume();
    });
    expect(received).toBe('3456 wanted\n');
    socket.destroy();
  });

  test('Medium: rejects naming the port when the relay refuses, not handing back a dead pipe', async () => {
    const path = await relayStandIn('refused\n');
    await expect(dialReach(path, 3456)).rejects.toThrow('Nothing listens on port 3456');
  });

  test('Medium: rejects when the socket is not there (no live run) instead of hanging', async () => {
    await expect(dialReach('/nonexistent/reach.sock', 1)).rejects.toThrow('could not be reached');
  });
});
