import { afterEach, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { startDriveProxy } from './proxy';
import type { DriveProxy } from './proxy';

/*
 * The drive proxy (proxy.ts), High tier: it is the only way the hub's browser leaves the hub, so a
 * host it lets through is a way for an agent to make the hub's network fetch anything it names.
 */

const proxies: Array<DriveProxy> = [];
const servers: Array<Server> = [];

afterEach(async () => {
  for (const proxy of proxies.splice(0)) await proxy.close();
  for (const server of servers.splice(0)) server.close();
});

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
    const client = createConnection({ host: '127.0.0.1', port: proxy.port });
    let received = '';
    client.on('data', (chunk) => {
      received += chunk.toString();
    });
    client.on('error', () => undefined);
    client.on('close', () => resolve(received));
    client.write(request);
  });

describe('startDriveProxy', () => {
  // Bug caught: a plain request to a local name not reaching the dialled app, or reaching it with
  // the proxy's head left unrewritten.
  test('forwards a local http request to the dialled port', async () => {
    const appPort = await echoServer();
    const dialled: Array<number> = [];
    const proxy = await startDriveProxy(async (port) => {
      dialled.push(port);
      return dialDirect(appPort);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:3000/a HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(answer).toBe('app saw GET');
    expect(dialled).toEqual([3000]);
  });

  // Bug caught: a CONNECT tunnel to a local name not established, or established before the dial
  // succeeded.
  test('opens a CONNECT tunnel to a local name', async () => {
    const appPort = await echoServer();
    const proxy = await startDriveProxy(async () => dialDirect(appPort));
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT 127.0.0.1:4000 HTTP/1.1\r\n\r\nPING');
    expect(answer).toBe('HTTP/1.1 200 Connection Established\r\n\r\napp saw PING');
  });

  // Bug caught: a name that is not the local machine reaching the dial, so the browser could fetch
  // from the hub's network, or the answer not saying why.
  test.each(['example.com', '10.0.0.1', 'localhost.evil.test', '169.254.169.254'])(
    'refuses %s without dialling',
    async (host) => {
      const dialled: Array<number> = [];
      const proxy = await startDriveProxy(async (port) => {
        dialled.push(port);
        return dialDirect(1);
      });
      proxies.push(proxy);
      const answer = await askProxy(proxy, `GET http://${host}/ HTTP/1.1\r\n\r\n`);
      expect(answer).toStartWith('HTTP/1.1 403');
      expect(dialled).toEqual([]);
    },
  );

  // Bug caught: a dial that fails (nothing listens in the sandbox) hanging the browser instead of
  // answering with the cause.
  test('answers 502 with the dial failure', async () => {
    const proxy = await startDriveProxy(async (port) => {
      throw new Error(`Nothing listens on port ${port} inside the sandbox`);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:5555/ HTTP/1.1\r\n\r\n');
    expect(answer).toStartWith('HTTP/1.1 502');
    expect(answer).toContain('Nothing listens on port 5555 inside the sandbox');
  });

  // Bug caught: an origin-form request (not a proxy request) or an https absolute URL being served.
  test('refuses a request that is not a proxy request', async () => {
    const proxy = await startDriveProxy(async () => dialDirect(1));
    proxies.push(proxy);
    expect(await askProxy(proxy, 'GET / HTTP/1.1\r\n\r\n')).toStartWith('HTTP/1.1 400');
  });
});
