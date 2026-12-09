import { afterEach, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDriveProxy } from './proxy';
import type { DriveProxy } from './proxy';
import type { DialApp } from './reach';

const proxies: Array<DriveProxy> = [];
const servers: Array<Server> = [];

afterEach(async () => {
  for (const proxy of proxies.splice(0)) await proxy.close();
  for (const server of servers.splice(0)) server.close();
});

const startLoopback = async (dial: DialApp): Promise<DriveProxy> =>
  startDriveProxy(dial, { kind: 'loopback' });

const echoServer = async (): Promise<number> => {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (chunk) => socket.end(`app saw ${chunk.toString().split(' ')[0]}`));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

const dialDirect = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const askProxy = async (proxy: DriveProxy, request: string): Promise<string> =>
  new Promise((resolve) => {
    const client = createConnection({ host: '127.0.0.1', port: proxy.port ?? 0 });
    let received = '';
    client.on('data', (chunk) => {
      received += chunk.toString();
    });
    client.on('error', () => undefined);
    client.on('close', () => resolve(received));
    client.write(request);
  });

describe('startDriveProxy', () => {
  test('High: forwards a local http request to the dialled port with its head rewritten', async () => {
    const appPort = await echoServer();
    const dialled: Array<number> = [];
    const proxy = await startLoopback(async (port) => {
      dialled.push(port);
      return dialDirect(appPort);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:3000/a HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(answer).toBe('app saw GET');
    expect(dialled).toEqual([3000]);
  });

  test('High: opens a CONNECT tunnel to a local name, and only once the dial succeeded', async () => {
    const appPort = await echoServer();
    const proxy = await startLoopback(async () => dialDirect(appPort));
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT 127.0.0.1:4000 HTTP/1.1\r\n\r\nPING');
    expect(answer).toBe('HTTP/1.1 200 Connection Established\r\n\r\napp saw PING');
  });

  test.each(['example.com', '10.0.0.1', 'localhost.evil.test', '169.254.169.254'])(
    'refuses %s without dialling',
    async (host) => {
      const dialled: Array<number> = [];
      const proxy = await startLoopback(async (port) => {
        dialled.push(port);
        return dialDirect(1);
      });
      proxies.push(proxy);
      const answer = await askProxy(proxy, `GET http://${host}/ HTTP/1.1\r\n\r\n`);
      expect(answer).toStartWith('HTTP/1.1 403');
      expect(dialled).toEqual([]);
    },
  );

  test('High: answers 502 with the dial failure instead of hanging the browser', async () => {
    const proxy = await startLoopback(async (port) => {
      throw new Error(`Nothing listens on port ${port} inside the sandbox`);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:5555/ HTTP/1.1\r\n\r\n');
    expect(answer).toStartWith('HTTP/1.1 502');
    expect(answer).toContain('Nothing listens on port 5555 inside the sandbox');
  });

  test('High: refuses a request that is not a proxy request', async () => {
    const proxy = await startLoopback(async () => dialDirect(1));
    proxies.push(proxy);
    expect(await askProxy(proxy, 'GET / HTTP/1.1\r\n\r\n')).toStartWith('HTTP/1.1 400');
  });

  test("High: serves a socket and opens no TCP port in the hub's network for it", async () => {
    const appPort = await echoServer();
    const directory = mkdtempSync(join(tmpdir(), 'drive-proxy-'));
    const path = join(directory, 'proxy.sock');
    const proxy = await startDriveProxy(async () => dialDirect(appPort), { kind: 'socket', path });
    proxies.push(proxy);
    const answer = await new Promise<string>((resolve) => {
      const client = createConnection({ path });
      let received = '';
      client.on('data', (chunk) => {
        received += chunk.toString();
      });
      client.on('close', () => resolve(received));
      client.write('GET http://localhost:3000/a HTTP/1.1\r\nHost: x\r\n\r\n');
    });
    rmSync(directory, { recursive: true, force: true });
    expect(proxy.port).toBeNull();
    expect(answer).toBe('app saw GET');
  });

  test('High: cuts off the queued tail of a large app response when the app closes before the browser has read it', async () => {
    const queuedBytes = 16 * 1024 * 1024;
    let sent = false;
    const app = new Duplex({
      allowHalfOpen: false,
      read() {
        if (sent) return;
        sent = true;
        this.push(Buffer.alloc(queuedBytes));
        this.push(null);
      },
      write: (_chunk, _encoding, done) => done(),
    });
    const appClosed = new Promise<void>((resolve) => app.once('close', () => resolve()));
    const proxy = await startLoopback(async () => app as unknown as Socket);
    proxies.push(proxy);
    const client = createConnection({ host: '127.0.0.1', port: proxy.port ?? 0 });
    client.pause();
    client.on('error', () => undefined);
    client.write('GET http://localhost:3000/big.js HTTP/1.1\r\nHost: x\r\n\r\n');
    await appClosed;
    const received = await new Promise<number>((resolve) => {
      let bytes = 0;
      client.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      client.on('close', () => resolve(bytes));
      client.resume();
    });
    expect(received).toBe(queuedBytes);
  });
});
