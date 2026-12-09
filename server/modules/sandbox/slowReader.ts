import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';

export const BIG_BODY_BYTES = 8_000_000;
const READ_TICK_MS = 2;
const READ_BYTES_PER_TICK = 64 * 1024;

export const serveBigBody = async (servers: Array<Server>): Promise<number> => {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.resume();
    socket.end(Buffer.alloc(BIG_BODY_BYTES));
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

export const connectTo = async (
  target: { host: string; port: number } | { path: string },
  allowHalfOpen = false,
): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ ...target, allowHalfOpen });
    socket.once('connect', () => {
      resolve(socket);
    });
    socket.once('error', reject);
  });

export const readSlowly = async (socket: Socket): Promise<number> =>
  new Promise((resolve) => {
    let received = 0;
    socket.on('error', () => undefined);
    socket.on('readable', () => undefined);
    const take = (bytes?: number): void => {
      const chunk: unknown = socket.read(bytes);
      if (chunk instanceof Buffer) received += chunk.length;
    };
    const reading = setInterval(() => {
      take(READ_BYTES_PER_TICK);
    }, READ_TICK_MS);
    socket.on('close', () => {
      clearInterval(reading);
      take();
      resolve(received);
    });
  });
