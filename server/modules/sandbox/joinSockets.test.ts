import { afterEach, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { joinSockets } from './relay';
import { BIG_BODY_BYTES, connectTo, serveBigBody } from './slowReader';

const servers: Array<Server> = [];
const CLOSE_WAITED_MS = 1500;
const IDLE_LIMIT_MS = 200;
const CHUNK_BYTES = 64 * 1024;

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const listenJoined = async (
  upstreamPort: number,
  onJoined: (front: Socket) => void,
  idleMs: number | null = null,
): Promise<number> => {
  const server = createServer((front) => {
    front.on('error', () => undefined);
    const upstream = createConnection({ host: '127.0.0.1', port: upstreamPort });
    upstream.on('error', () => undefined);
    joinSockets(front, upstream, idleMs);
    onJoined(front);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

describe('joinSockets', () => {
  test('High: cuts off the tail of a response when the upstream closes while the reader has not taken it', async () => {
    const chunkCount = 40;
    const upstream = new Duplex({
      allowHalfOpen: false,
      read() {
        for (let sent = 0; sent < chunkCount; sent += 1) this.push(Buffer.alloc(CHUNK_BYTES));
        this.push(null);
      },
      write: (_chunk, _encoding, done) => done(),
    });
    const taken = { bytes: 0 };
    const held: { current: { bytes: number; done: () => void } | null } = { current: null };
    const release = (): void => {
      if (held.current === null) return;
      taken.bytes += held.current.bytes;
      const { done } = held.current;
      held.current = null;
      done();
    };
    const reader = new Duplex({
      read: () => undefined,
      write: (chunk: Buffer, _encoding, done) => {
        held.current = { bytes: chunk.length, done };
      },
    });
    const pump = setInterval(() => {
      if (!upstream.readableEnded) release();
    }, 1);
    joinSockets(reader as unknown as Socket, upstream as unknown as Socket, null);
    await new Promise<void>((resolve) => upstream.once('close', () => resolve()));
    clearInterval(pump);
    for (let guard = 0; guard < chunkCount * 4 && !reader.destroyed; guard += 1) {
      release();
      await Bun.sleep(1);
    }
    expect(taken.bytes).toBe(chunkCount * CHUNK_BYTES);
  });

  test('High: leaves a connection open for ever when a peer read everything and never closed', async () => {
    const upstreamPort = await serveBigBody(servers);
    const fronts: Array<Socket> = [];
    const frontPort = await listenJoined(upstreamPort, (front) => fronts.push(front));
    const client = await connectTo({ host: '127.0.0.1', port: frontPort }, true);
    client.on('error', () => undefined);
    const received = await new Promise<number>((resolve) => {
      let bytes = 0;
      client.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      client.on('end', () => resolve(bytes));
    });
    expect(received).toBe(BIG_BODY_BYTES);
    const [front] = fronts;
    const closedInTime = await Promise.race([
      new Promise<boolean>((resolve) => {
        if (front?.destroyed) resolve(true);
        front?.once('close', () => resolve(true));
      }),
      Bun.sleep(CLOSE_WAITED_MS).then(() => false),
    ]);
    client.destroy();
    expect(closedInTime).toBe(true);
  });

  test('High: holds an upstream open for ever when the client goes silent and an idle limit is set', async () => {
    const upstreamSockets: Array<Socket> = [];
    const upstream = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.resume();
      upstreamSockets.push(socket);
    });
    servers.push(upstream);
    await new Promise<void>((resolve) => upstream.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const address = upstream.address();
    const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
    const frontPort = await listenJoined(upstreamPort, () => undefined, IDLE_LIMIT_MS);
    const client = await connectTo({ host: '127.0.0.1', port: frontPort });
    client.on('error', () => undefined);
    client.write('hello');
    const closedInTime = await Promise.race([
      new Promise<boolean>((resolve) => {
        const poll = setInterval(() => {
          if (upstreamSockets[0]?.destroyed === true) {
            clearInterval(poll);
            resolve(true);
          }
        }, 20);
      }),
      Bun.sleep(CLOSE_WAITED_MS).then(() => false),
    ]);
    client.destroy();
    expect(closedInTime).toBe(true);
  });
});
